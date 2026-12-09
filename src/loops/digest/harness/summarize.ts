import { z } from "zod";
import { AiSettings, runAgent } from "../../../framework/harness/agent.js";
import type { Config } from "../infra/config.js";
import type { Changes } from "../../../framework/harness/sensors/folder.js";

// The one place this loop asks the AI for judgment: what do these changes
// amount to? Everything around it (when to ask, whether to ask, what it may
// read, how much it may spend) is decided by code.

export const Digest = z.object({
  headline: z.string().describe("One sentence: what changed overall"),
  changes: z
    .array(z.object({ file: z.string(), summary: z.string().describe("What this file is now about, based on reading it") }))
    .describe("Added and modified files you read. Removed files cannot be read: list them only if their name says something"),
  attention: z.array(z.string()).describe("Things the owner should look at: risky edits, leftovers, open TODOs. Empty if none"),
});
export type Digest = z.infer<typeof Digest>;

const MAX_LISTED = 200;

export function digestPrompt(changes: Changes, language: string): string {
  const list = (label: string, files: string[]) =>
    files.length ? `${label} (${files.length}):\n${files.slice(0, MAX_LISTED).map((f) => `- ${f}`).join("\n")}${files.length > MAX_LISTED ? `\n- ... and ${files.length - MAX_LISTED} more` : ""}` : "";
  return [
    "Files in the current directory changed since the last look.",
    list("Added", changes.added),
    list("Modified", changes.modified),
    list("Removed", changes.removed),
    "Read the added and modified files you need (most relevant first) and summarize what changed for the folder's owner.",
    "Only state what you read. Do not guess the content of files you did not open.",
    `Write every text field in ${language}.`,
  ]
    .filter(Boolean)
    .join("\n\n");
}

/** Checks code can make on a digest beyond its schema. Each problem rejects it. */
export function verifyDigest(changes: Changes, digest: Digest): string[] {
  const problems: string[] = [];
  if (!digest.headline.trim()) problems.push("the headline is empty");
  const changed = new Set([...changes.added, ...changes.modified, ...changes.removed]);
  for (const c of digest.changes) if (!changed.has(c.file)) problems.push(`it describes ${c.file}, which did not change`);
  return problems;
}

export async function summarize(dir: string, changes: Changes, cfg: Pick<Config, "language" | "ai" | "limits">): Promise<{ digest: Digest; costUsd: number; ai: string }> {
  const run = await runAgent({
    prompt: digestPrompt(changes, cfg.language),
    system: "You summarize recent changes in a folder for its owner. You can only read files in this folder.",
    output: Digest,
    read: [dir], // wall: read-only, and nothing outside this folder
    ai: cfg.ai ? AiSettings.parse(cfg.ai) : undefined, // this loop's own AI, if set; otherwise the one chosen in setup
    maxTurns: cfg.limits.maxTurns,
    maxBudgetUsd: cfg.limits.maxCostPerRunUsd,
    timeoutMs: cfg.limits.timeoutMinutes * 60_000,
  });
  return { digest: run.output, costUsd: run.costUsd, ai: `${run.provider} · ${run.model}` };
}
