import os from "node:os";
import path from "node:path";
import { fileKey, loopHome } from "../../../framework/infra/home.js";

// Where this loop keeps its files. The framework derives the folders from the
// loop name; everything below stays inside them. The last look of each target,
// the schedule, the cost ledger and the trace are kept by the framework there too.

export const home = loopHome("digest");

export const paths = {
  configFile: path.join(home.configDir, "config.json"),
  /** One Markdown file per digest. */
  digestDir: (target: string) => path.join(home.stateDir, "digests", fileKey(target)),
};

export function expandHome(p: string): string {
  return p === "~" || p.startsWith("~/") ? path.join(os.homedir(), p.slice(1)) : p;
}
