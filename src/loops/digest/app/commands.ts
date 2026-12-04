import fs from "node:fs";
import path from "node:path";
import type { Command } from "commander";
import { registerLoop } from "../../../framework/app/loop-commands.js";
import { parseDuration } from "../../../framework/infra/duration.js";
import { loadConfig, saveConfig } from "../infra/config.js";
import { home } from "../infra/paths.js";
import { describeChanges, describeDigest, runCycle } from "./cycle.js";

// The loop's command group: `agent-loop-kit digest <command>`. run, list,
// remove, resume and watch come from the framework; this file adds `add`.

export function register(program: Command): void {
  const digest = registerLoop(program, {
    name: "digest",
    description: "summarize what changed in registered folders",
    home,
    targets: () => Object.entries(loadConfig().targets).map(([key, t]) => ({ key, interval: t.interval, enabled: t.enabled, detail: t.dir })),
    remove: (key) => {
      const cfg = loadConfig();
      if (!cfg.targets[key]) throw new Error(`not registered: ${key}`);
      delete cfg.targets[key];
      saveConfig(cfg);
    },
    runCycle: (key) => runCycle(key),
    describeWork: describeChanges,
    describeDone: (o) => describeDigest(o.result.digest, o.costUsd, o.delivered.file),
  });

  digest
    .command("add <name> <dir>")
    .description("register a folder to watch")
    .option("--interval <dur>", "how often to look, e.g. 10m", "15m")
    .action((name: string, dir: string, o: { interval: string }) => {
      parseDuration(o.interval);
      const abs = path.resolve(dir);
      if (!fs.statSync(abs, { throwIfNoEntry: false })?.isDirectory()) throw new Error(`not a folder: ${abs}`);
      const cfg = loadConfig();
      cfg.targets[name] = { dir: abs, interval: o.interval, enabled: true };
      saveConfig(cfg);
      console.log(`registered ${name} → ${abs} (every ${o.interval})`);
    });
}
