import path from "node:path";
import type { LoopHome } from "../infra/home.js";
import { appendJsonl, readJsonl } from "./store.js";

// Exit: a spending ledger per loop, shared by every agent call of that loop, so
// its daily cap holds across cycles, restarts and concurrent work. Each loop has
// its own ledger: one loop running away cannot use up another loop's budget.

const ledger = (home: LoopHome) => path.join(home.stateDir, "cost-ledger.jsonl");

export function recordCost(home: LoopHome, key: string, usd: number): void {
  appendJsonl(ledger(home), { key, usd });
}

/** Total this loop spent today (ledger dates are ISO, so "today" is the UTC date). */
export function costToday(home: LoopHome, now = new Date()): number {
  const today = now.toISOString().slice(0, 10);
  return readJsonl<{ at: string; usd: number }>(ledger(home))
    .filter((e) => String(e.at).startsWith(today))
    .reduce((sum, e) => sum + Number(e.usd || 0), 0);
}
