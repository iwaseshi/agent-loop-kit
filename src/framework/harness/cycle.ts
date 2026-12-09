import path from "node:path";
import { fileKey, type LoopHome } from "../infra/home.js";
import { AgentError } from "./ai/types.js";
import { costToday, recordCost } from "./budget.js";
import type { Limiter } from "./limiter.js";
import { appendJsonl, readJson, writeJsonAtomic } from "./store.js";

// One cycle of a loop for one target. The order is the same for every loop:
//
//   look (code, free) → find work (code) → nothing? remember what was seen, stop ($0)
//     → wait for a slot → under today's cap? → act (the AI) → record the cost
//     → verify (code checks the answer) → deliver (save, notify) → remember what was seen
//
// What was seen is saved only after delivery. A failed, capped or interrupted
// cycle therefore finds the same work again next time instead of losing it.
// A loop supplies the four steps; it does not re-implement this order.

export interface CycleSpec<Seen, Work, Result, Delivered> {
  home: LoopHome;
  /** The target this cycle is for (a key of the loop's config). */
  key: string;
  /** Sensor: what the target looks like now. Plain code, no AI. Must be JSON-serializable. */
  look(): Promise<Seen> | Seen;
  /** What there is to do, comparing with the last look (null on the first look). Return null for nothing. */
  findWork(prev: Seen | null, seen: Seen): Work | null;
  /** The AI step. Call runAgent here. */
  act(work: Work): Promise<{ result: Result; costUsd: number }>;
  /**
   * Optional sensor on the AI's answer, in code: what the schema cannot say
   * (e.g. "every file it names is one that changed"). Return the problems; any
   * problem rejects the answer. A rejected answer is paid for, not delivered,
   * and the same work is tried again next cycle, so repeated rejections back
   * off and pause the target like any other failure.
   */
  verify?(work: Work, result: Result): string[];
  /** Keep or send the result (files, notifications). Its return value is recorded in the trace. */
  deliver(work: Work, result: Result, costUsd: number): Promise<Delivered> | Delivered;
  /** This loop's daily spending cap (UTC days), shared by all its targets. */
  dailyCostCapUsd: number;
  /** Shared by all targets of the loop: how many AI steps may run at once. */
  slots: Limiter;
}

export type CycleOutcome<Work, Result, Delivered> =
  | { kind: "baseline" } // first look and nothing to do: remembered
  | { kind: "idle" } // nothing new; the AI was not called
  | { kind: "capped"; work: Work; capUsd: number } // today's cap reached; the work waits for the next cycle
  | { kind: "done"; work: Work; result: Result; costUsd: number; delivered: Delivered };

/** The AI's answer failed the loop's own checks (CycleSpec.verify). */
export class AnswerRejected extends Error {
  constructor(public problems: string[]) {
    super(`the AI's answer was rejected: ${problems.join("; ")}`);
  }
}

/** Where the last look of a target is kept. */
export const seenFile = (home: LoopHome, key: string) => path.join(home.stateDir, "seen", `${fileKey(key)}.json`);
/** Every cycle that called the AI, with its cost. */
export const traceFile = (home: LoopHome) => path.join(home.stateDir, "trace.jsonl");

export async function runLoopCycle<Seen, Work, Result, Delivered>(spec: CycleSpec<Seen, Work, Result, Delivered>): Promise<CycleOutcome<Work, Result, Delivered>> {
  const { home, key } = spec;
  const seen = await spec.look();
  const prev = readJson<Seen | null>(seenFile(home, key), null);
  const work = spec.findWork(prev, seen);
  if (work === null) {
    writeJsonAtomic(seenFile(home, key), seen);
    return { kind: prev === null ? "baseline" : "idle" };
  }

  return spec.slots.run(async () => {
    if (costToday(home) >= spec.dailyCostCapUsd) return { kind: "capped", work, capUsd: spec.dailyCostCapUsd };
    let acted: { result: Result; costUsd: number };
    try {
      acted = await spec.act(work);
    } catch (e) {
      const costUsd = e instanceof AgentError ? e.costUsd : 0;
      if (costUsd) recordCost(home, key, costUsd); // a failed run still costs money
      appendJsonl(traceFile(home), { key, kind: "failed", costUsd, error: (e as Error).message.slice(0, 300) });
      throw e;
    }
    recordCost(home, key, acted.costUsd);
    const problems = spec.verify?.(work, acted.result) ?? [];
    if (problems.length) {
      appendJsonl(traceFile(home), { key, kind: "rejected", costUsd: acted.costUsd, problems });
      throw new AnswerRejected(problems);
    }
    const delivered = await spec.deliver(work, acted.result, acted.costUsd);
    writeJsonAtomic(seenFile(home, key), seen);
    appendJsonl(traceFile(home), { key, kind: "done", costUsd: acted.costUsd, delivered });
    return { kind: "done", work, result: acted.result, costUsd: acted.costUsd, delivered };
  });
}
