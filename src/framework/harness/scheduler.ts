import path from "node:path";
import { fileKey, type LoopHome } from "../infra/home.js";
import { readJson, writeJsonAtomic } from "./store.js";

// A loop over independent targets (folders, repositories, accounts...), each with its own
// interval. Exits are built in: exponential backoff on failure and auto-pause
// after too many failures in a row. One target failing never stops the others.

// ---- pure scheduling decisions (unit-tested) ----------------------------

export interface ScheduleState {
  nextRunAt?: string; // ISO; absent = due now
  cycleFailures: number; // consecutive failed cycles; reset by a good one
  autoPausedAt?: string;
  autoPausedReason?: string;
}

export const AUTO_PAUSE_AFTER = 5;
const MAX_BACKOFF_FACTOR = 16;

/**
 * Due when the scheduled time has passed. A missed window (e.g. the Mac slept
 * through several intervals) yields exactly one catch-up cycle, not one per
 * missed interval, because only a single nextRunAt is kept.
 */
export function isDue(s: ScheduleState, now: Date): boolean {
  if (s.autoPausedAt) return false;
  return !s.nextRunAt || new Date(s.nextRunAt).getTime() <= now.getTime();
}

/** Next state after a cycle: interval on success; exponential backoff on failure; auto-pause at the limit. */
export function afterCycle(prev: ScheduleState, failed: boolean, intervalMs: number, now: Date, reason?: string): ScheduleState {
  if (!failed) return { cycleFailures: 0, nextRunAt: new Date(now.getTime() + intervalMs).toISOString() };
  const cycleFailures = prev.cycleFailures + 1;
  const factor = Math.min(2 ** cycleFailures, MAX_BACKOFF_FACTOR);
  const next: ScheduleState = { cycleFailures, nextRunAt: new Date(now.getTime() + intervalMs * factor).toISOString() };
  if (cycleFailures >= AUTO_PAUSE_AFTER) {
    next.autoPausedAt = now.toISOString();
    next.autoPausedReason = reason ?? "too many consecutive failures";
  }
  return next;
}

// ---- persistence ---------------------------------------------------------
// One file per target inside the loop's own state folder.

export const scheduleFile = (home: LoopHome, key: string) => path.join(home.stateDir, "schedule", `${fileKey(key)}.json`);

export function loadSchedule(home: LoopHome, key: string): ScheduleState {
  return readJson<ScheduleState>(scheduleFile(home, key), { cycleFailures: 0 });
}

function saveSchedule(home: LoopHome, key: string, s: ScheduleState): void {
  writeJsonAtomic(scheduleFile(home, key), s);
}

/** Clears auto-pause and backoff, and makes the target due immediately. */
export function resetSchedule(home: LoopHome, key: string): void {
  saveSchedule(home, key, { cycleFailures: 0 });
}

// ---- the loop ------------------------------------------------------------

export interface Target {
  key: string;
  intervalMs: number;
  enabled: boolean;
}

export interface CycleResult {
  failed: boolean;
  /** Why it failed; kept as the auto-pause reason. */
  reason?: string;
}

export interface SchedulerDeps<R extends CycleResult> {
  home: LoopHome;
  /**
   * Re-read on every tick, so targets can be added, paused or resumed without a restart.
   * maxConcurrent caps whole cycles running at once (default: no cap). To cap the
   * expensive part only, leave it out and use a Limiter (limiter.ts) inside runCycle.
   */
  targets(): { targets: Target[]; maxConcurrent?: number };
  /** One cycle of work for a target. Throwing counts as a failed cycle. */
  runCycle(key: string): Promise<R>;
  /** Called after the schedule is updated. `result` is undefined when the cycle threw. */
  onCycleEnd?(key: string, next: ScheduleState, result: R | undefined, error?: string): void | Promise<void>;
  onTickError?(e: Error): void;
  onDrain?(inFlight: number): void;
  now?: () => Date;
}

/**
 * Runs cycles until `signal` aborts. Starting means "check now": every target
 * gets one cycle as soon as a slot is free, regardless of a nextRunAt left by
 * an earlier run (auto-pause still applies).
 */
export async function runScheduler<R extends CycleResult>(deps: SchedulerDeps<R>, signal: AbortSignal, tickMs = 30_000): Promise<void> {
  const now = deps.now ?? (() => new Date());
  const inFlight = new Map<string, Promise<void>>();

  const startCycle = (t: Target) => {
    const p = (async () => {
      let result: R | undefined;
      let error: string | undefined;
      try {
        result = await deps.runCycle(t.key);
      } catch (e) {
        error = (e as Error).message;
      }
      const failed = result ? result.failed : true;
      const reason = (error ?? result?.reason ?? "").slice(0, 300) || undefined;
      const next = afterCycle(loadSchedule(deps.home, t.key), failed, t.intervalMs, now(), reason);
      saveSchedule(deps.home, t.key, next);
      await deps.onCycleEnd?.(t.key, next, result, error);
    })().finally(() => inFlight.delete(t.key));
    inFlight.set(t.key, p);
  };

  let checkOnStart: Set<string> | undefined;
  while (!signal.aborted) {
    try {
      const { targets, maxConcurrent = Infinity } = deps.targets();
      checkOnStart ??= new Set(targets.map((t) => t.key));
      for (const t of targets) {
        if (inFlight.size >= maxConcurrent) break;
        if (inFlight.has(t.key) || !t.enabled) continue;
        const s = loadSchedule(deps.home, t.key);
        if (s.autoPausedAt || (!checkOnStart.has(t.key) && !isDue(s, now()))) continue;
        checkOnStart.delete(t.key);
        startCycle(t);
      }
    } catch (e) {
      deps.onTickError?.(e as Error); // e.g. a broken config file; keep the loop alive
    }
    await sleep(tickMs, signal);
  }
  if (inFlight.size) deps.onDrain?.(inFlight.size);
  await Promise.allSettled(inFlight.values());
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const t = setTimeout(done, ms);
    function done() {
      clearTimeout(t);
      signal.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done);
  });
}
