import { runScheduler } from "../../../framework/harness/scheduler.js";
import { hhmm, parseDuration } from "../../../framework/infra/duration.js";
import { loadConfig } from "../infra/config.js";
import { home } from "../infra/paths.js";
import { describeOutcome, runCycle, type CycleOutcome } from "./cycle.js";

// The digest loop wired onto the generic scheduler: which targets exist, what
// one cycle is, and what to print. Timing, backoff and auto-pause are the
// framework's (framework/harness/scheduler.ts).

export async function watch(log: (line: string) => void, signal: AbortSignal, tickMs = 30_000): Promise<void> {
  await runScheduler<{ failed: boolean; outcome: CycleOutcome }>(
    {
      home,
      targets: () => ({
        targets: Object.entries(loadConfig().targets).map(([key, t]) => ({ key, intervalMs: parseDuration(t.interval), enabled: t.enabled })),
      }),
      runCycle: async (key) => ({ failed: false, outcome: await runCycle(key) }),
      onCycleEnd: (key, next, result, error) => {
        if (result) for (const line of describeOutcome(key, result.outcome)) log(line);
        if (error) log(`[${key}] failed: ${error}`);
        if (next.autoPausedAt) log(`[${key}] paused after ${next.cycleFailures} failures in a row (resume: agent-loop-kit digest resume ${key})`);
        else log(`[${key}] next check at ${hhmm(new Date(next.nextRunAt!))}`);
      },
      onTickError: (e) => log(`scheduling error: ${e.message}`),
      onDrain: (n) => log(`waiting for ${n} running cycle(s) to finish`),
    },
    signal,
    tickMs,
  );
}
