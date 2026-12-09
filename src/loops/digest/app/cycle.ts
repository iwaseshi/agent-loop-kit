import fs from "node:fs";
import { runLoopCycle, type CycleOutcome } from "../../../framework/harness/cycle.js";
import { createLimiter } from "../../../framework/harness/limiter.js";
import { changeCount, folderChange, takeSnapshot, type Changes } from "../../../framework/harness/sensors/folder.js";
import { notify as osNotify } from "../../../framework/infra/notify.js";
import { loadConfig } from "../infra/config.js";
import { expandHome, home } from "../infra/paths.js";
import { renderDigestMarkdown, writeDigest } from "../harness/digests.js";
import { summarize as aiSummarize, verifyDigest, type Digest } from "../harness/summarize.js";

// The digest loop's four steps. The order around them (skip when nothing
// changed, the daily cap, recording cost, remembering what was seen only after
// the digest is written) is the framework's: framework/harness/cycle.ts.
//
//   look:      the folder's file list (code, free)
//   findWork:  which files were added, modified or removed
//   act:       the AI reads them and writes a digest
//   verify:    every file it describes must be one that changed
//   deliver:   save the digest as Markdown, notify

export type DigestResult = Awaited<ReturnType<typeof aiSummarize>>;
export type DigestOutcome = CycleOutcome<Changes, DigestResult, { file: string }>;

export interface CycleDeps {
  summarize: typeof aiSummarize;
  notify: (title: string, message: string) => Promise<void>;
  now: () => Date;
}

const defaults: CycleDeps = { summarize: aiSummarize, notify: osNotify, now: () => new Date() };

// AI runs (slow, cost money) share one limit across targets in this process.
const slots = createLimiter(() => loadConfig().maxConcurrentRuns);

export async function runCycle(target: string, deps: Partial<CycleDeps> = {}): Promise<DigestOutcome> {
  const d = { ...defaults, ...deps };
  const cfg = loadConfig();
  const t = cfg.targets[target];
  if (!t) throw new Error(`not registered: ${target}`);
  const dir = expandHome(t.dir);
  if (!fs.existsSync(dir)) throw new Error(`folder not found: ${dir}`);

  return runLoopCycle({
    home,
    key: target,
    dailyCostCapUsd: cfg.dailyCostCapUsd,
    slots,
    look: () => takeSnapshot(dir),
    findWork: folderChange,
    act: async (changes) => {
      const result = await d.summarize(dir, changes, cfg);
      return { result, costUsd: result.costUsd };
    },
    verify: (changes, result) => verifyDigest(changes, result.digest),
    deliver: async (changes, result, costUsd) => {
      const at = d.now();
      const file = writeDigest(target, renderDigestMarkdown(target, result.digest, changes, costUsd, at, result.ai), at);
      await d.notify(`digest: ${target}`, result.digest.headline);
      return { file };
    },
  });
}

export const describeChanges = (c: Changes) => `${changeCount(c)} changed file(s)`;

export function describeDigest(digest: Digest, costUsd: number, file: string): string[] {
  return [`${digest.headline}  ($${costUsd.toFixed(3)})`, ...digest.attention.map((a) => `  ! ${a}`), `  → ${file}`];
}
