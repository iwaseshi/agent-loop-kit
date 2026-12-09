import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { render, validate, type Answers } from "../tools/new-loop.js";

// The generator's promise: a new loop compiles, passes the architecture tests
// and its own tests right away. Checked for real, on a copy of this repository.
// These tests also run in projects made from the kit, so they use loop names a
// project is unlikely to have, and do not rely on the sample loop being there.

const base: Answers = {
  name: "kit-check-folder",
  description: "Tell me what changed in my notes",
  source: "folder",
  task: "Summarize what changed and flag anything that looks unfinished",
  notify: false,
  interval: "15m",
  dailyCapUsd: 1,
  runCapUsd: 0.2,
};

test("new-loop: answers are checked before anything is written", () => {
  assert.deepEqual(validate(base), []);
  const bad = validate({ ...base, name: "Bad_Name", source: "web" as never, task: " ", interval: "soon", runCapUsd: 5 });
  assert.equal(bad.length, 5);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "new-loop-root-"));
  fs.mkdirSync(path.join(root, "src", "loops", "taken"), { recursive: true });
  assert.match(validate({ ...base, name: "taken" }, root).join(), /already exists/);
  assert.match(validate({ ...base, name: "setup" }).join(), /built-in/);
});

test("new-loop: answers that are code-like stay text in the generated code", () => {
  const files = render({ ...base, task: 'say "hi" ${process.exit(1)} `x`', description: "a\\b" });
  const ask = files.get("src/loops/kit-check-folder/harness/ask.ts")!;
  assert.ok(ask.includes(`export const TASK = ${JSON.stringify('say "hi" ${process.exit(1)} `x`')};`));
  assert.deepEqual([...files.keys()].filter((f) => f.startsWith("test/")), ["test/kit-check-folder.test.ts"]);
});

test("new-loop: generated loops (folder and command) compile, follow the architecture and pass their tests", { timeout: 300_000 }, () => {
  const repo = path.resolve(".");
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "new-loop-"));
  for (const p of ["src", "tools", "kit.json", "tsconfig.json", "tsconfig.base.json", "package.json"]) fs.cpSync(path.join(repo, p), path.join(tmp, p), { recursive: true });
  fs.mkdirSync(path.join(tmp, "test"));
  fs.copyFileSync(path.join(repo, "test/architecture.test.ts"), path.join(tmp, "test/architecture.test.ts"));
  fs.symlinkSync(path.join(repo, "node_modules"), path.join(tmp, "node_modules"));

  const gen = (args: string[]) => spawnSync(process.execPath, ["--import", "tsx", "tools/new-loop.ts", ...args, "--yes"], { cwd: tmp, encoding: "utf8" });
  const common = ["--description", "d", "--task", "summarize the change", "--no-notify"];
  for (const [name, source] of [["kit-check-folder", "folder"], ["kit-check-command", "command"]]) {
    const r = gen(["--name", name, "--source", source, ...common]);
    assert.equal(r.status, 0, r.stderr);
  }
  const again = gen(["--name", "kit-check-folder", "--source", "folder", ...common]);
  assert.notEqual(again.status, 0);
  assert.match(again.stderr, /already exists/);
  const missing = gen(["--name", "x"]);
  assert.match(missing.stderr, /missing: --description, --task/);

  const { NODE_TEST_CONTEXT: _nested, ...env } = process.env; // let the inner test run report on its own
  const sh = (cmd: string, args: string[]) => execFileSync(cmd, args, { cwd: tmp, env, encoding: "utf8", stdio: "pipe" });
  sh(process.execPath, [path.join(repo, "node_modules/typescript/bin/tsc"), "-b"]);
  const out = sh(process.execPath, ["--import", "tsx", "--test", "--test-reporter=tap", "test/architecture.test.ts", "test/kit-check-folder.test.ts", "test/kit-check-command.test.ts"]);
  assert.match(out, /# fail 0/);
  assert.match(out, /# pass 16/); // 4 architecture tests + 6 per generated loop
  const help = sh(process.execPath, ["--import", "tsx", "src/cli.ts", "kit-check-command", "--help"]);
  for (const c of ["add", "list", "remove", "resume", "run", "watch"]) assert.match(help, new RegExp(`\\b${c}\\b`));
});
