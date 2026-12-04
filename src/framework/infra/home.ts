import os from "node:os";
import path from "node:path";

// Where each loop keeps its files. Every loop gets its own config, state and
// cache folder, derived from its name, so two loops can never write to the same
// file: the framework parts that touch disk (cost ledger, lock, schedule) take a
// LoopHome instead of a path, and a loop cannot point them elsewhere.
//
//   ~/.config/agent-loop-kit/loops/<name>/
//   ~/.local/state/agent-loop-kit/loops/<name>/
//   ~/.cache/agent-loop-kit/loops/<name>/
//
// AGENT_LOOP_KIT_HOME=<dir> moves everything to <dir>/{config,state,cache}/loops/<name>/
// (used by tests).

const APP = "agent-loop-kit"; // rename when you copy this template
const HOME_ENV = "AGENT_LOOP_KIT_HOME";
const LOOP_NAME = /^[a-z][a-z0-9-]*$/;

export interface LoopHome {
  name: string;
  configDir: string;
  stateDir: string;
  cacheDir: string;
}

/** The app-wide roots that hold every loop's folder. Read at call time so tests can set the env first. */
export function homeRoots(): { config: string; state: string; cache: string } {
  const home = process.env[HOME_ENV];
  if (home) return { config: path.join(home, "config"), state: path.join(home, "state"), cache: path.join(home, "cache") };
  return {
    config: path.join(os.homedir(), ".config", APP),
    state: path.join(os.homedir(), ".local", "state", APP),
    cache: path.join(os.homedir(), ".cache", APP),
  };
}

export function loopHome(name: string): LoopHome {
  if (!LOOP_NAME.test(name)) throw new Error(`invalid loop name "${name}" (use lowercase letters, digits and -)`);
  const roots = homeRoots();
  return {
    name,
    configDir: path.join(roots.config, "loops", name),
    stateDir: path.join(roots.state, "loops", name),
    cacheDir: path.join(roots.cache, "loops", name),
  };
}

/** A key (e.g. "owner/repo") as one safe path segment. */
export function fileKey(key: string): string {
  return key.replace(/[^A-Za-z0-9._-]/g, "__");
}
