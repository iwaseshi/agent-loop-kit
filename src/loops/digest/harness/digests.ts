import fs from "node:fs";
import path from "node:path";
import { paths } from "../infra/paths.js";
import type { Changes } from "../../../framework/harness/sensors/folder.js";
import type { Digest } from "./summarize.js";

// Trace: every digest is kept as a Markdown file the user can read later.

export function renderDigestMarkdown(target: string, digest: Digest, changes: Changes, costUsd: number, at: Date, ai?: string): string {
  return [
    `# ${target} — ${at.toISOString()}`,
    `${digest.headline}\n\n+${changes.added.length} / ~${changes.modified.length} / -${changes.removed.length} files · $${costUsd.toFixed(3)}${ai ? ` · ${ai}` : ""}`,
    `## Changes\n${digest.changes.map((c) => `- **${c.file}**: ${c.summary}`).join("\n") || "_none_"}`,
    ...(digest.attention.length ? [`## Worth a look\n${digest.attention.map((a) => `- ${a}`).join("\n")}`] : []),
    ...(changes.removed.length ? [`## Removed\n${changes.removed.map((f) => `- ${f}`).join("\n")}`] : []),
  ].join("\n\n") + "\n";
}

export function writeDigest(target: string, markdown: string, at: Date): string {
  const dir = paths.digestDir(target);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${at.toISOString().replace(/[:.]/g, "-")}.md`);
  fs.writeFileSync(file, markdown, "utf8");
  return file;
}
