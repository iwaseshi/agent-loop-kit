import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { update } from "../tools/kit-update.js";

// kit:update on a fake kit repository and a project copied from it without
// git history (as "Use this template" does).

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8" }).trim();

function writeAll(dir: string, files: Record<string, string | null>) {
  for (const [f, c] of Object.entries(files)) {
    const p = path.join(dir, f);
    if (c === null) fs.rmSync(p, { force: true });
    else {
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, c);
    }
  }
}
const read = (dir: string, f: string) => (fs.existsSync(path.join(dir, f)) ? fs.readFileSync(path.join(dir, f), "utf8") : null);

const manifest = JSON.stringify({ rules: { paths: [] }, local: { paths: ["README.md", "kit.json", "src/loops/**"] } });
const v1 = {
  "kit.manifest.json": manifest,
  "kit.json": JSON.stringify({ app: "agent-loop-kit", homeEnv: "AGENT_LOOP_KIT_HOME" }),
  "README.md": "kit readme\n",
  "src/framework/a.ts": "a1\n",
  "src/framework/b.ts": "line1\nline2\nline3\nline4\nline5\n",
  "src/framework/c.ts": "same\n",
  "tools/old.ts": "old\n",
  "tools/edited-here.ts": "x\n",
  "src/loops/digest/x.ts": "digest1\n",
};
const v2 = {
  "src/framework/a.ts": "a2\n", // changed in the kit only
  "src/framework/b.ts": "line1 (kit)\nline2\nline3\nline4\nline5\n", // both changed, apart
  "src/framework/c.ts": "kit\n", // both changed, same line
  "src/framework/new.ts": "new\n", // added in the kit
  "tools/old.ts": null, // deleted in the kit
  "tools/edited-here.ts": null, // deleted in the kit, changed here
  "README.md": "kit readme 2\n", // the project's own
  "src/loops/digest/x.ts": "digest2\n", // the project's own (and deleted here)
};

function setup() {
  const kit = fs.mkdtempSync(path.join(os.tmpdir(), "kit-"));
  git(kit, "init", "-q", "-b", "main");
  writeAll(kit, v1);
  git(kit, "add", "-A");
  git(kit, "commit", "-qm", "v1");
  const base = git(kit, "rev-parse", "HEAD");
  writeAll(kit, v2);
  git(kit, "add", "-A");
  git(kit, "commit", "-qm", "v2");
  const next = git(kit, "rev-parse", "HEAD");

  const project = fs.mkdtempSync(path.join(os.tmpdir(), "project-"));
  writeAll(project, v1); // a copy of v1, with no history in common
  writeAll(project, {
    "kit.json": JSON.stringify({ app: "my-loops", homeEnv: "MY_LOOPS_HOME" }),
    "README.md": "my readme\n",
    "src/framework/b.ts": "line1\nline2\nline3\nline4\nline5 (mine)\n",
    "src/framework/c.ts": "mine\n",
    "src/framework/mine.ts": "my generic part\n",
    "tools/edited-here.ts": "x, changed here\n",
    "src/loops/digest/x.ts": null,
  });
  git(project, "init", "-q");
  git(project, "add", "-A");
  git(project, "commit", "-qm", "my project");
  return { kit, project, base, next };
}

test("kit:update: the kit's changes come in, the project's changes stay, overlaps are reported", () => {
  const { kit, project, base, next } = setup();
  const r = update({ root: project, repo: kit });

  assert.equal(r.base, base);
  assert.ok(r.baseGuessed, "kit.json had no version: the base is found by matching files");
  assert.equal(r.next, next);
  assert.equal(read(project, "src/framework/a.ts"), "a2\n");
  assert.equal(read(project, "src/framework/new.ts"), "new\n");
  assert.equal(read(project, "tools/old.ts"), null);
  assert.equal(read(project, "src/framework/b.ts"), "line1 (kit)\nline2\nline3\nline4\nline5 (mine)\n");
  assert.match(read(project, "src/framework/c.ts")!, /<<<<<<< this project\nmine\n[\s\S]*>>>>>>> kit /);
  assert.deepEqual(r.conflicts, ["src/framework/c.ts"]);
  assert.deepEqual(r.merged, ["src/framework/b.ts"]);
  assert.deepEqual(r.kept.map((k) => k.file), ["tools/edited-here.ts"]);
  assert.equal(read(project, "tools/edited-here.ts"), "x, changed here\n");

  // the project's own files and additions are untouched; a sample it deleted stays deleted
  assert.equal(read(project, "README.md"), "my readme\n");
  assert.equal(read(project, "src/framework/mine.ts"), "my generic part\n");
  assert.equal(read(project, "src/loops/digest/x.ts"), null);
  const kitJson = JSON.parse(read(project, "kit.json")!);
  assert.deepEqual(kitJson, { app: "my-loops", homeEnv: "MY_LOOPS_HOME", kit: { repo: kit, version: next } });
});

test("kit:update: refuses uncommitted changes, changes nothing on a dry run, and is a no-op when up to date", () => {
  const { kit, project, next } = setup();
  fs.writeFileSync(path.join(project, "src/framework/a.ts"), "dirty\n");
  assert.throws(() => update({ root: project, repo: kit }), /uncommitted changes/);
  git(project, "checkout", "--", ".");

  const dry = update({ root: project, repo: kit, dryRun: true });
  assert.deepEqual(dry.updated, ["src/framework/a.ts"]);
  assert.equal(read(project, "src/framework/a.ts"), "a1\n");
  assert.equal(git(project, "status", "--porcelain"), "");

  // once recorded, the next run starts from the recorded version and finds nothing to do
  const first = update({ root: project, repo: kit, force: true });
  assert.equal(first.next, next);
  git(project, "add", "-A");
  git(project, "commit", "-qm", "kit update");
  const again = update({ root: project, repo: kit });
  assert.equal(again.base, next);
  assert.equal(again.baseGuessed, false);
  assert.deepEqual([again.updated, again.added, again.deleted, again.merged, again.conflicts], [[], [], [], [], []]);
});
