import fs from "node:fs";
import path from "node:path";
import type { Command } from "commander";
import { acquireLock } from "../../../framework/harness/lock.js";
import { loadSchedule, resetSchedule } from "../../../framework/harness/scheduler.js";
import { parseDuration } from "../../../framework/infra/duration.js";
import { loadConfig, saveConfig } from "../infra/config.js";
import { home, paths } from "../infra/paths.js";
import { describeOutcome, runCycle } from "./cycle.js";
import { watch } from "./watch.js";

// The loop's command group: `agent-loop-kit digest <command>`. cli.ts only
// calls register(); each loop owns its commands.

export function register(program: Command): void {
  const digest = program.command("digest").description("summarize what changed in registered folders");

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

  digest
    .command("list")
    .description("list registered folders")
    .action(() => {
      const entries = Object.entries(loadConfig().targets);
      if (!entries.length) return console.log("nothing registered (run: agent-loop-kit digest add <name> <dir>)");
      for (const [name, t] of entries) {
        const s = loadSchedule(home, name);
        const state = s.autoPausedAt ? `paused: ${s.autoPausedReason}` : t.enabled ? "enabled" : "disabled";
        console.log(`${name.padEnd(20)} ${state.padEnd(10)} every ${t.interval.padEnd(5)} ${t.dir}${s.nextRunAt ? `  next: ${new Date(s.nextRunAt).toLocaleString()}` : ""}`);
      }
    });

  digest
    .command("remove <name>")
    .description("unregister a folder (its digests are kept)")
    .action((name: string) => {
      const cfg = loadConfig();
      if (!cfg.targets[name]) throw new Error(`not registered: ${name}`);
      delete cfg.targets[name];
      saveConfig(cfg);
      console.log(`removed ${name} (digests kept in ${paths.digestDir(name)})`);
    });

  digest
    .command("resume <name>")
    .description("lift an auto-pause and check now")
    .action((name: string) => {
      resetSchedule(home, name);
      console.log(`resumed ${name}`);
    });

  digest
    .command("run [name]")
    .description("one cycle now, for one folder or all")
    .action(async (name?: string) => {
      const names = name ? [name] : Object.keys(loadConfig().targets);
      for (const n of names) {
        try {
          for (const line of describeOutcome(n, await runCycle(n))) console.log(line);
        } catch (e) {
          console.error(`[${n}] failed: ${(e as Error).message}`); // one folder failing doesn't stop the others
          process.exitCode = 1;
        }
      }
    });

  digest
    .command("watch")
    .description("keep running: look at each folder on its interval (Ctrl-C to stop)")
    .option("--tick <dur>", "how often to check which folders are due", "30s")
    .action(async (o: { tick: string }) => {
      const release = acquireLock(home);
      const ac = new AbortController();
      const stop = () => ac.abort();
      process.on("SIGINT", stop);
      process.on("SIGTERM", stop);
      const log = (line: string) => console.log(`${new Date().toLocaleTimeString()} ${line}`);
      log(`watching ${Object.keys(loadConfig().targets).length} folder(s); state: ${home.stateDir}`);
      try {
        await watch(log, ac.signal, parseDuration(o.tick));
      } finally {
        release();
      }
    });
}
