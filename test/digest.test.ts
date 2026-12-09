import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { HOME_ENV } from "../src/framework/infra/app.js";

// Tests for the sample loop. The AI is replaced by a fake, so these check the
// harness: when the AI is called, what it is given, and what is kept.

process.env[HOME_ENV] = fs.mkdtempSync(path.join(os.tmpdir(), "digest-"));
const { loadConfig, saveConfig } = await import("../src/loops/digest/infra/config.js");
const { home } = await import("../src/loops/digest/infra/paths.js");
const { runCycle } = await import("../src/loops/digest/app/cycle.js");
const { diffSnapshots } = await import("../src/framework/harness/sensors/folder.js");
const { seenFile } = await import("../src/framework/harness/cycle.js");
const { digestPrompt } = await import("../src/loops/digest/harness/summarize.js");
const { AgentError } = await import("../src/framework/harness/agent.js");
const { costToday, recordCost } = await import("../src/framework/harness/budget.js");

function register(name: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `folder-${name}-`));
  fs.writeFileSync(path.join(dir, "a.md"), "one");
  fs.mkdirSync(path.join(dir, "node_modules"));
  fs.writeFileSync(path.join(dir, "node_modules", "ignored.js"), "x");
  const cfg = loadConfig();
  cfg.targets[name] = { dir, interval: "15m", enabled: true };
  saveConfig(cfg);
  return dir;
}

/** A stand-in for the AI that records each call. */
function fakeAI(costUsd = 0.01) {
  const calls: { added: string[]; modified: string[]; removed: string[] }[] = [];
  const summarize = async (_dir: string, changes: { added: string[]; modified: string[]; removed: string[] }) => {
    calls.push(changes);
    return { digest: { headline: "h", changes: [], attention: [] }, costUsd, ai: "fake" };
  };
  return { calls, deps: { summarize, notify: async () => {} } };
}

test("snapshot diff: added, removed, modified", () => {
  const prev = { a: { size: 1, mtimeMs: 1 }, b: { size: 1, mtimeMs: 1 }, c: { size: 1, mtimeMs: 1 } };
  const next = { a: { size: 1, mtimeMs: 1 }, b: { size: 2, mtimeMs: 1 }, d: { size: 1, mtimeMs: 1 } };
  assert.deepEqual(diffSnapshots(prev, next), { added: ["d"], removed: ["c"], modified: ["b"] });
});

test("cycle: first look and no changes never call the AI", async () => {
  register("quiet");
  const ai = fakeAI();
  assert.equal((await runCycle("quiet", ai.deps)).kind, "baseline");
  assert.equal((await runCycle("quiet", ai.deps)).kind, "idle");
  assert.equal(ai.calls.length, 0);
});

test("cycle: changes are summarized once; cost, digest and what was seen are kept", async () => {
  const dir = register("busy");
  const ai = fakeAI(0.02);
  await runCycle("busy", ai.deps);
  fs.writeFileSync(path.join(dir, "b.md"), "two");
  fs.writeFileSync(path.join(dir, "node_modules", "also-ignored.js"), "y");
  const before = costToday(home);
  const o = await runCycle("busy", ai.deps);
  assert.equal(o.kind, "done");
  assert.deepEqual(ai.calls, [{ added: ["b.md"], modified: [], removed: [] }]);
  assert.ok(Math.abs(costToday(home) - before - 0.02) < 1e-9);
  assert.ok(o.kind === "done" && fs.existsSync(o.delivered.file));
  assert.equal((await runCycle("busy", ai.deps)).kind, "idle"); // what was seen moved forward
  assert.equal(ai.calls.length, 1);
});

test("cycle: a failed run is paid for and retried next time", async () => {
  const dir = register("flaky");
  await runCycle("flaky", fakeAI().deps);
  fs.writeFileSync(path.join(dir, "b.md"), "two");
  const before = costToday(home);
  const failing = { summarize: async () => { throw new AgentError("error_max_turns", 0.05); }, notify: async () => {} };
  await assert.rejects(runCycle("flaky", failing), /error_max_turns/);
  assert.ok(Math.abs(costToday(home) - before - 0.05) < 1e-9);
  const ai = fakeAI();
  assert.equal((await runCycle("flaky", ai.deps)).kind, "done"); // the same change, not lost
  assert.deepEqual(ai.calls[0].added, ["b.md"]);
});

test("cycle: at the daily cap the AI is not called, and the change waits", async () => {
  const dir = register("capped");
  const ai = fakeAI();
  await runCycle("capped", ai.deps);
  fs.writeFileSync(path.join(dir, "b.md"), "two");
  recordCost(home, "other", loadConfig().dailyCostCapUsd); // someone used up today's budget
  assert.equal((await runCycle("capped", ai.deps)).kind, "capped");
  assert.equal(ai.calls.length, 0);
  assert.ok(fs.existsSync(seenFile(home, "capped")));
});

test("prompt: lists the changes, caps long lists, and sets the language", () => {
  const many = Array.from({ length: 205 }, (_, i) => `f${i}.md`);
  const p = digestPrompt({ added: many, modified: ["m.md"], removed: ["r.md"] }, "Japanese");
  assert.match(p, /Added \(205\)/);
  assert.match(p, /\.\.\. and 5 more/);
  assert.match(p, /- m\.md/);
  assert.match(p, /in Japanese/);
});

test("verify: a digest about files that did not change is rejected, paid for, and the change is tried again", async () => {
  const dir = register("inventive");
  const cfg = loadConfig();
  cfg.dailyCostCapUsd = 1000; // an earlier test used up today's cap in this shared home
  saveConfig(cfg);
  await runCycle("inventive", fakeAI().deps);
  fs.writeFileSync(path.join(dir, "b.md"), "two");
  const before = costToday(home);
  const inventing = {
    summarize: async () => ({ digest: { headline: "h", changes: [{ file: "made-up.md", summary: "?" }], attention: [] }, costUsd: 0.03, ai: "fake" }),
    notify: async () => {},
  };
  await assert.rejects(runCycle("inventive", inventing), /rejected: it describes made-up\.md, which did not change/);
  assert.ok(Math.abs(costToday(home) - before - 0.03) < 1e-9);
  const ai = fakeAI();
  assert.equal((await runCycle("inventive", ai.deps)).kind, "done");
  assert.deepEqual(ai.calls[0].added, ["b.md"]);
});
