import fs from "node:fs";
import path from "node:path";

// The app's own name, read from kit.json at the repository root. Projects made
// from this template rename the app there, not in the framework, so updates of
// the framework can be taken over as they are.
//
//   app      the command name, and the folder name under ~/.config, ~/.local/state and ~/.cache
//   homeEnv  the environment variable that moves all those folders (used by tests)

const NAME = /^[a-z][a-z0-9-]*$/;
const ENV = /^[A-Z][A-Z0-9_]*$/;

/** The folder holding kit.json: found by walking up from this file, so it works from src/ (tsx) and dist/ alike. */
function findRoot(): string {
  for (let dir = import.meta.dirname; ; dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, "kit.json"))) return dir;
    if (path.dirname(dir) === dir) throw new Error(`kit.json not found above ${import.meta.dirname}`);
  }
}

export const appRoot = findRoot();

function load(): { app: string; homeEnv: string } {
  const file = path.join(appRoot, "kit.json");
  const raw = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
  const app = raw.app;
  const homeEnv = raw.homeEnv;
  if (typeof app !== "string" || !NAME.test(app)) throw new Error(`${file}: "app" must be lowercase letters, digits and - (got ${JSON.stringify(app)})`);
  if (typeof homeEnv !== "string" || !ENV.test(homeEnv)) throw new Error(`${file}: "homeEnv" must be like MY_APP_HOME (got ${JSON.stringify(homeEnv)})`);
  return { app, homeEnv };
}

const settings = load();

/** The command name, e.g. "agent-loop-kit". */
export const APP = settings.app;
/** e.g. "AGENT_LOOP_KIT_HOME". */
export const HOME_ENV = settings.homeEnv;
