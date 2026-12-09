import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { HOME_ENV } from "../src/framework/infra/app.js";

// Tests for src/framework/. Each test that touches disk gets its own home.
const freshHome = (tag: string) => (process.env[HOME_ENV] = fs.mkdtempSync(path.join(os.tmpdir(), `${tag}-`)));

const { afterCycle, AUTO_PAUSE_AFTER, isDue } = await import("../src/framework/harness/scheduler.js");

test("scheduler: due, catch-up after sleep, backoff and auto-pause", () => {
  const t0 = new Date("2026-12-02T00:00:00Z");
  const min = 60_000;
  assert.equal(isDue({ cycleFailures: 0 }, t0), true); // never run
  const ok = afterCycle({ cycleFailures: 0 }, false, 15 * min, t0);
  assert.equal(isDue(ok, new Date(t0.getTime() + 14 * min)), false);
  assert.equal(isDue(ok, new Date(t0.getTime() + 15 * min)), true);
  // slept 3 hours: still a single nextRunAt, so exactly one catch-up cycle
  assert.equal(isDue(ok, new Date(t0.getTime() + 180 * min)), true);

  let s = { cycleFailures: 0 } as ReturnType<typeof afterCycle>;
  const gaps: number[] = [];
  for (let i = 0; i < AUTO_PAUSE_AFTER; i++) {
    s = afterCycle(s, true, 10 * min, t0, "remote: HTTP 403");
    gaps.push((new Date(s.nextRunAt!).getTime() - t0.getTime()) / min);
  }
  assert.deepEqual(gaps, [20, 40, 80, 160, 160]); // x2, x4, x8, x16, capped
  assert.ok(s.autoPausedAt);
  assert.equal(s.autoPausedReason, "remote: HTTP 403");
  assert.equal(isDue(s, new Date(t0.getTime() + 1_000 * min)), false);
  assert.equal(afterCycle(s, false, 10 * min, t0).cycleFailures, 0);
});

test("scheduler: runs every target on start, records failures, skips disabled targets", async () => {
  freshHome("sched");
  const { runScheduler, loadSchedule } = await import("../src/framework/harness/scheduler.js");
  const { loopHome } = await import("../src/framework/infra/home.js");
  const home = loopHome("test-loop");
  const ran: string[] = [];
  const ended: string[] = [];
  const ac = new AbortController();
  await runScheduler(
    {
      home,
      targets: () => ({
        maxConcurrent: 5,
        targets: [
          { key: "o/ok", intervalMs: 60_000, enabled: true },
          { key: "o/boom", intervalMs: 60_000, enabled: true },
          { key: "o/off", intervalMs: 60_000, enabled: false },
        ],
      }),
      runCycle: async (k) => {
        ran.push(k);
        if (k === "o/boom") throw new Error("remote: HTTP 403");
        return { failed: false };
      },
      onCycleEnd: (k, _next, _r, error) => {
        ended.push(error ? `${k}:${error}` : k);
        if (ended.length === 2) ac.abort();
      },
    },
    ac.signal,
    5,
  );
  assert.deepEqual(ran.sort(), ["o/boom", "o/ok"]);
  assert.deepEqual(ended.sort(), ["o/boom:remote: HTTP 403", "o/ok"]);
  assert.equal(loadSchedule(home, "o/ok").cycleFailures, 0);
  assert.equal(loadSchedule(home, "o/boom").cycleFailures, 1);
});

test("scheduler: without maxConcurrent, a slow target does not delay checking the others", async () => {
  freshHome("sched");
  const { runScheduler } = await import("../src/framework/harness/scheduler.js");
  const { loopHome } = await import("../src/framework/infra/home.js");
  const started: string[] = [];
  const ac = new AbortController();
  let releaseSlow!: () => void;
  await runScheduler(
    {
      home: loopHome("test-loop"),
      targets: () => ({ targets: [{ key: "o/slow", intervalMs: 60_000, enabled: true }, { key: "o/fast", intervalMs: 60_000, enabled: true }] }),
      runCycle: async (k) => {
        started.push(k);
        if (k === "o/slow") await new Promise<void>((r) => (releaseSlow = r));
        else releaseSlow(); // o/fast started while o/slow was still running
        return { failed: false };
      },
      onCycleEnd: () => {
        if (started.length === 2) ac.abort();
      },
    },
    ac.signal,
    10,
  );
  assert.deepEqual(started, ["o/slow", "o/fast"]);
});

test("limiter: never runs more than the limit at once, and hands slots to waiters in order", async () => {
  const { createLimiter } = await import("../src/framework/harness/limiter.js");
  const limiter = createLimiter(() => 1);
  const log: string[] = [];
  let peak = 0;
  const job = (name: string) =>
    limiter.run(
      async () => {
        peak = Math.max(peak, limiter.active);
        log.push(`start ${name}`);
        await new Promise((r) => setTimeout(r, 5));
        log.push(`end ${name}`);
      },
      () => log.push(`wait ${name}`),
    );
  await Promise.all([job("a"), job("b"), job("c")]);
  assert.equal(peak, 1);
  assert.equal(limiter.active, 0);
  assert.deepEqual(log, ["start a", "wait b", "wait c", "end a", "start b", "end b", "start c", "end c"]);
});

test("loop homes: each loop gets its own folders, ledger and lock", async () => {
  freshHome("homes");
  const { loopHome } = await import("../src/framework/infra/home.js");
  const { recordCost, costToday } = await import("../src/framework/harness/budget.js");
  const { acquireLock } = await import("../src/framework/harness/lock.js");
  const a = loopHome("loop-a");
  const b = loopHome("loop-b");
  assert.notEqual(a.stateDir, b.stateDir);
  assert.throws(() => loopHome("../escape"));
  recordCost(a, "x", 3);
  assert.equal(costToday(a), 3);
  assert.equal(costToday(b), 0); // a's spending does not touch b's daily cap
  const releaseA = acquireLock(a);
  const releaseB = acquireLock(b); // different loops run side by side
  assert.throws(() => acquireLock(a), /already running/);
  releaseA();
  releaseB();
});

test("parseDuration", async () => {
  const { parseDuration } = await import("../src/framework/infra/duration.js");
  assert.equal(parseDuration("30s"), 30_000);
  assert.equal(parseDuration("15m"), 900_000);
  assert.equal(parseDuration("1h"), 3_600_000);
  assert.throws(() => parseDuration("15"));
});

test("command sensor: the first look and the same output are not work; changed lines are counted as a multiset", async () => {
  const { outputChange } = await import("../src/framework/harness/sensors/command.js");
  const out = (text: string) => ({ text, sha256: text, truncated: false });
  assert.equal(outputChange(null, out("a")), null);
  assert.equal(outputChange(out("a\nb"), out("a\nb")), null);
  const c = outputChange(out("a\nb\nb"), out("b\nc\nb\nb"))!;
  assert.deepEqual([c.addedLines, c.removedLines], [["c", "b"], ["a"]]);
});
