import os from "node:os";
import path from "node:path";
import { fileKey, loopHome } from "../../../framework/infra/home.js";

// Where this loop keeps its files. The framework derives the folders from the
// loop name; everything below stays inside them.

export const home = loopHome("digest");

export const paths = {
  configFile: path.join(home.configDir, "config.json"),
  /** Last seen file list of a target: what "changed" is measured against. */
  snapshotFile: (target: string) => path.join(home.stateDir, "snapshots", `${fileKey(target)}.json`),
  /** One Markdown file per digest. */
  digestDir: (target: string) => path.join(home.stateDir, "digests", fileKey(target)),
  /** Every cycle that called the AI: what changed, what it cost. */
  traceFile: path.join(home.stateDir, "trace.jsonl"),
};

export function expandHome(p: string): string {
  return p === "~" || p.startsWith("~/") ? path.join(os.homedir(), p.slice(1)) : p;
}
