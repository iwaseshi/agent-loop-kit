import type { Command } from "commander";
import type { CycleOutcome } from "../harness/cycle.js";
import { acquireLock } from "../harness/lock.js";
import { loadSchedule, resetSchedule, runScheduler } from "../harness/scheduler.js";
import { hhmm, parseDuration } from "../infra/duration.js";
import type { LoopHome } from "../infra/home.js";

// The commands every loop has: run, list, remove, resume, watch. A loop adds
// only what differs (how a target is added) to the group this returns.

export interface LoopTarget {
  key: string;
  interval: string;
  enabled: boolean;
  /** One line about the target for `list`, e.g. its folder or command. */
  detail: string;
}

export interface LoopCli<Work, Result, Delivered> {
  name: string;
  description: string;
  home: LoopHome;
  /** Read on every use, so `watch` picks up targets added or removed while it runs. */
  targets(): LoopTarget[];
  remove(key: string): void;
  runCycle(key: string): Promise<CycleOutcome<Work, Result, Delivered>>;
  /** Short description of found work, e.g. "3 changed files". */
  describeWork(work: Work): string;
  /** Lines for a cycle that called the AI. */
  describeDone(outcome: Extract<CycleOutcome<Work, Result, Delivered>, { kind: "done" }>): string[];
}

export function describeOutcome<W, R, D>(loop: LoopCli<W, R, D>, key: string, o: CycleOutcome<W, R, D>): string[] {
  const tag = `[${key}]`;
  switch (o.kind) {
    case "baseline":
      return [`${tag} first look: remembered (changes from now on will be handled)`];
    case "idle":
      return [`${tag} nothing new (AI not called)`];
    case "capped":
      return [`${tag} ${loop.describeWork(o.work)}, but today's cap ($${o.capUsd}) is reached; will retry next cycle`];
    case "done":
      return loop.describeDone(o).map((l) => `${tag} ${l}`);
  }
}

/** Runs every target on its interval until `signal` aborts. */
export async function watchLoop<W, R, D>(loop: LoopCli<W, R, D>, log: (line: string) => void, signal: AbortSignal, tickMs = 30_000): Promise<void> {
  await runScheduler<{ failed: boolean; outcome: CycleOutcome<W, R, D> }>(
    {
      home: loop.home,
      targets: () => ({ targets: loop.targets().map((t) => ({ key: t.key, intervalMs: parseDuration(t.interval), enabled: t.enabled })) }),
      runCycle: async (key) => ({ failed: false, outcome: await loop.runCycle(key) }),
      onCycleEnd: (key, next, result, error) => {
        if (result) for (const line of describeOutcome(loop, key, result.outcome)) log(line);
        if (error) log(`[${key}] failed: ${error}`);
        if (next.autoPausedAt) log(`[${key}] paused after ${next.cycleFailures} failures in a row (resume: ${loop.name} resume ${key})`);
        else log(`[${key}] next check at ${hhmm(new Date(next.nextRunAt!))}`);
      },
      onTickError: (e) => log(`scheduling error: ${e.message}`),
      onDrain: (n) => log(`waiting for ${n} running cycle(s) to finish`),
    },
    signal,
    tickMs,
  );
}

/** Adds `<name> run|list|remove|resume|watch` and returns the group for the loop's own commands (such as `add`). */
export function registerLoop<W, R, D>(program: Command, loop: LoopCli<W, R, D>): Command {
  const group = program.command(loop.name).description(loop.description);

  group
    .command("list")
    .description("list registered targets")
    .action(() => {
      const targets = loop.targets();
      if (!targets.length) return console.log(`nothing registered (run: ${loop.name} add ...)`);
      for (const t of targets) {
        const s = loadSchedule(loop.home, t.key);
        const state = s.autoPausedAt ? `paused: ${s.autoPausedReason}` : t.enabled ? "enabled" : "disabled";
        console.log(`${t.key.padEnd(20)} ${state.padEnd(10)} every ${t.interval.padEnd(5)} ${t.detail}${s.nextRunAt ? `  next: ${new Date(s.nextRunAt).toLocaleString()}` : ""}`);
      }
    });

  group
    .command("remove <key>")
    .description("unregister a target (what it produced is kept)")
    .action((key: string) => {
      loop.remove(key);
      console.log(`removed ${key}`);
    });

  group
    .command("resume <key>")
    .description("lift an auto-pause and check now")
    .action((key: string) => {
      resetSchedule(loop.home, key);
      console.log(`resumed ${key}`);
    });

  group
    .command("run [key]")
    .description("one cycle now, for one target or all")
    .action(async (key?: string) => {
      const keys = key ? [key] : loop.targets().map((t) => t.key);
      for (const k of keys) {
        try {
          for (const line of describeOutcome(loop, k, await loop.runCycle(k))) console.log(line);
        } catch (e) {
          console.error(`[${k}] failed: ${(e as Error).message}`); // one target failing doesn't stop the others
          process.exitCode = 1;
        }
      }
    });

  group
    .command("watch")
    .description("keep running: check each target on its interval (Ctrl-C to stop)")
    .option("--tick <dur>", "how often to check which targets are due", "30s")
    .action(async (o: { tick: string }) => {
      const release = acquireLock(loop.home);
      const ac = new AbortController();
      const stop = () => ac.abort();
      process.on("SIGINT", stop);
      process.on("SIGTERM", stop);
      const log = (line: string) => console.log(`${new Date().toLocaleTimeString()} ${line}`);
      log(`watching ${loop.targets().length} target(s); state: ${loop.home.stateDir}`);
      try {
        await watchLoop(loop, log, ac.signal, parseDuration(o.tick));
      } finally {
        release();
      }
    });

  return group;
}
