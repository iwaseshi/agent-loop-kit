import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { parseDuration } from "../../../framework/infra/duration.js";
import { paths } from "./paths.js";

// Contract: what the user can configure, validated on every read.

const Interval = z.string().refine((s) => {
  try {
    parseDuration(s);
    return true;
  } catch {
    return false;
  }
}, "use e.g. 30s, 15m, 1h");

const Target = z.object({
  dir: z.string(),
  interval: Interval.default("15m"),
  enabled: z.boolean().default(true),
});

const Limits = z.object({
  maxCostPerRunUsd: z.number().positive().default(0.3),
  maxTurns: z.number().int().positive().default(20),
  timeoutMinutes: z.number().positive().default(5),
});

export const Config = z.object({
  targets: z.record(z.string(), Target).default({}),
  /** Language the AI writes the digest in. */
  language: z.string().default("English"),
  /**
   * Use this AI for this loop instead of the one chosen in `agent-loop-kit setup`
   * (same shape as ai.json). Checked by the framework when the loop calls the AI.
   */
  ai: z.record(z.string(), z.unknown()).optional(),
  /** AI runs at the same time, across all targets. Checking for changes is never limited. */
  maxConcurrentRuns: z.number().int().positive().default(1),
  /** Spending cap per day (UTC) for this loop. */
  dailyCostCapUsd: z.number().positive().default(2),
  limits: Limits.default(Limits.parse({})),
});
export type Config = z.infer<typeof Config>;

export function loadConfig(): Config {
  if (!fs.existsSync(paths.configFile)) return Config.parse({});
  return Config.parse(JSON.parse(fs.readFileSync(paths.configFile, "utf8")));
}

export function saveConfig(cfg: Config): void {
  fs.mkdirSync(path.dirname(paths.configFile), { recursive: true });
  fs.writeFileSync(paths.configFile, JSON.stringify(Config.parse(cfg), null, 2) + "\n");
}

export const configExists = () => fs.existsSync(paths.configFile);
