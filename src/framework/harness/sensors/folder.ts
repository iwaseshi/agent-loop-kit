import fs from "node:fs";
import path from "node:path";

// Sensor (deterministic): which files were added, removed or modified since the
// last look. Plain code, so checking a folder that did not change costs nothing.

export type Snapshot = Record<string, { size: number; mtimeMs: number }>;

export interface Changes {
  added: string[];
  removed: string[];
  modified: string[];
}

const SKIP_DIRS = new Set([".git", "node_modules", "dist", "build", ".cache", ".venv", "__pycache__"]);
export const MAX_FILES = 5_000;

/** Files under dir (relative paths), skipping VCS / dependency / build folders. */
export function takeSnapshot(dir: string): Snapshot {
  const out: Snapshot = {};
  let count = 0;
  const walk = (rel: string) => {
    for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
      const p = rel ? path.join(rel, e.name) : e.name;
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name)) walk(p);
      } else if (e.isFile()) {
        if (++count > MAX_FILES) throw new Error(`more than ${MAX_FILES} files under ${dir}; register a smaller folder`);
        const st = fs.statSync(path.join(dir, p));
        out[p] = { size: st.size, mtimeMs: Math.floor(st.mtimeMs) };
      }
    }
  };
  walk("");
  return out;
}

export function diffSnapshots(prev: Snapshot, next: Snapshot): Changes {
  const added = Object.keys(next).filter((f) => !(f in prev));
  const removed = Object.keys(prev).filter((f) => !(f in next));
  const modified = Object.keys(next).filter((f) => f in prev && (prev[f].size !== next[f].size || prev[f].mtimeMs !== next[f].mtimeMs));
  return { added: added.sort(), removed: removed.sort(), modified: modified.sort() };
}

export const changeCount = (c: Changes) => c.added.length + c.removed.length + c.modified.length;

/** null when nothing changed. */
export function folderChange(prev: Snapshot | null, next: Snapshot): Changes | null {
  if (!prev) return null; // first look: remember, do not report every file as new
  const c = diffSnapshots(prev, next);
  return changeCount(c) ? c : null;
}
