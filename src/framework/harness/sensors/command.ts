import crypto from "node:crypto";
import { run } from "../../infra/exec.js";

// Sensor (deterministic): the output of a command, for anything a CLI can print
// (curl for a web page, gh api for GitHub, sqlite3 for a database, ...). The
// command runs without a shell. Its output is kept, so the next look can show
// what changed.

export interface CommandOutput {
  text: string;
  sha256: string;
  truncated: boolean;
}

export interface OutputChange {
  before: string;
  after: string;
  /** Lines that appeared / disappeared (a multiset difference, order ignored). */
  addedLines: string[];
  removedLines: string[];
}

export const MAX_OUTPUT_CHARS = 200_000;

export async function readCommand(argv: string[], opts: { cwd?: string; timeoutMs?: number } = {}): Promise<CommandOutput> {
  if (!argv.length) throw new Error("empty command");
  const out = await run(argv[0], argv.slice(1), { cwd: opts.cwd, timeoutMs: opts.timeoutMs ?? 60_000 });
  const truncated = out.length > MAX_OUTPUT_CHARS;
  const text = truncated ? out.slice(0, MAX_OUTPUT_CHARS) : out;
  return { text, sha256: crypto.createHash("sha256").update(out).digest("hex"), truncated };
}

/** null when the output is the same as last time, and on the first look (remember, do not report everything as new). */
export function outputChange(prev: CommandOutput | null, next: CommandOutput): OutputChange | null {
  if (!prev || prev.sha256 === next.sha256) return null;
  const before = prev.text;
  const count = (lines: string[]) => lines.reduce((m, l) => m.set(l, (m.get(l) ?? 0) + 1), new Map<string, number>());
  const minus = (a: string[], b: string[]) => {
    const left = count(b);
    return a.filter((l) => {
      const n = left.get(l) ?? 0;
      if (n) left.set(l, n - 1);
      return !n;
    });
  };
  const a = before.split("\n");
  const b = next.text.split("\n");
  return { before, after: next.text, addedLines: minus(b, a), removedLines: minus(a, b) };
}
