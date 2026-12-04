import fs from "node:fs";
import { AgentError } from "../../../framework/harness/agent.js";
import { costToday, recordCost } from "../../../framework/harness/budget.js";
import { createLimiter } from "../../../framework/harness/limiter.js";
import { appendJsonl, readJson, writeJsonAtomic } from "../../../framework/harness/store.js";
import { notify as osNotify } from "../../../framework/infra/notify.js";
import { loadConfig } from "../infra/config.js";
import { expandHome, home, paths } from "../infra/paths.js";
import { renderDigestMarkdown, writeDigest } from "../harness/digests.js";
import { changeCount, diffSnapshots, takeSnapshot, type Changes, type Snapshot } from "../harness/snapshot.js";
import { summarize as claudeSummarize, type Digest } from "../harness/summarize.js";

// One cycle for one target:
//   look (code, free) → nothing new? stop → under the daily cap? → ask the AI
//   (one slot shared by all targets) → record cost, keep the digest, notify.
// The snapshot is saved only after a digest is written, so a failed or capped
// cycle is retried next time instead of silently dropping those changes.

export type CycleOutcome =
  | { kind: "baseline"; files: number }
  | { kind: "unchanged" }
  | { kind: "capped"; changes: Changes; capUsd: number }
  | { kind: "summarized"; changes: Changes; digest: Digest; costUsd: number; file: string };

export interface CycleDeps {
  summarize: typeof claudeSummarize;
  notify: (title: string, message: string) => Promise<void>;
  now: () => Date;
}

const defaults: CycleDeps = { summarize: claudeSummarize, notify: osNotify, now: () => new Date() };

// AI runs (slow, cost money) share one limit across targets in this process.
const slots = createLimiter(() => loadConfig().maxConcurrentRuns);

export async function runCycle(target: string, deps: Partial<CycleDeps> = {}): Promise<CycleOutcome> {
  const d = { ...defaults, ...deps };
  const cfg = loadConfig();
  const t = cfg.targets[target];
  if (!t) throw new Error(`not registered: ${target}`);
  const dir = expandHome(t.dir);
  if (!fs.existsSync(dir)) throw new Error(`folder not found: ${dir}`);

  const next = takeSnapshot(dir);
  const prev = readJson<Snapshot | null>(paths.snapshotFile(target), null);
  if (!prev) {
    writeJsonAtomic(paths.snapshotFile(target), next); // first look: remember, do not summarize everything
    return { kind: "baseline", files: Object.keys(next).length };
  }
  const changes = diffSnapshots(prev, next);
  if (!changeCount(changes)) return { kind: "unchanged" };

  return slots.run(async () => {
    if (costToday(home) >= cfg.dailyCostCapUsd) return { kind: "capped", changes, capUsd: cfg.dailyCostCapUsd };
    let result: Awaited<ReturnType<typeof claudeSummarize>>;
    try {
      result = await d.summarize(dir, changes, cfg);
    } catch (e) {
      if (e instanceof AgentError && e.costUsd) recordCost(home, target, e.costUsd); // failed runs still cost money
      throw e;
    }
    recordCost(home, target, result.costUsd);
    const at = d.now();
    const file = writeDigest(target, renderDigestMarkdown(target, result.digest, changes, result.costUsd, at, result.ai), at);
    writeJsonAtomic(paths.snapshotFile(target), next);
    appendJsonl(paths.traceFile, { target, added: changes.added.length, modified: changes.modified.length, removed: changes.removed.length, costUsd: result.costUsd, file });
    await d.notify(`digest: ${target}`, result.digest.headline);
    return { kind: "summarized", changes, digest: result.digest, costUsd: result.costUsd, file };
  });
}

/** Terminal lines for an outcome. */
export function describeOutcome(target: string, o: CycleOutcome): string[] {
  const tag = `[${target}]`;
  switch (o.kind) {
    case "baseline":
      return [`${tag} first look: remembered ${o.files} files (changes from now on will be summarized)`];
    case "unchanged":
      return [`${tag} no changes (AI not called)`];
    case "capped":
      return [`${tag} ${changeCount(o.changes)} changed files, but today's cap ($${o.capUsd}) is reached; will retry next cycle`];
    case "summarized":
      return [
        `${tag} ${o.digest.headline}  ($${o.costUsd.toFixed(3)})`,
        ...o.digest.attention.map((a) => `${tag}   ! ${a}`),
        `${tag}   → ${o.file}`,
      ];
  }
}
