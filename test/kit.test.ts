import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";

// kit.manifest.json is the one list of what the kit treats specially. The
// guides and sensors that use it must stay in step with it: this test fails
// when they drift apart.

const manifest = JSON.parse(fs.readFileSync("kit.manifest.json", "utf8")) as { rules: { paths: string[] }; local: { paths: string[] } };
const settings = JSON.parse(fs.readFileSync(".claude/settings.json", "utf8")) as { permissions: { deny: string[] } };
const SCRIPTS = "package.json:scripts"; // part of a file: guarded by the rules check only

test("kit: Claude Code may edit none of the rule files, and its deny list names nothing else", () => {
  const fileRules = manifest.rules.paths.filter((p) => p !== SCRIPTS).map((p) => `Edit(/${p})`);
  assert.deepEqual([...settings.permissions.deny].sort(), fileRules.sort(), "keep .claude/settings.json deny in step with rules.paths in kit.manifest.json");
});

test("kit: every listed path exists, and no path is both a rule and the project's own", () => {
  const exists = (p: string) => fs.existsSync(p.replace(/:scripts$/, "").replace(/\/\*\*$/, ""));
  const missing = [...manifest.rules.paths, ...manifest.local.paths].filter((p) => !exists(p) && p !== "test/digest.test.ts" && !p.startsWith("src/loops/"));
  assert.deepEqual(missing, []);
  assert.deepEqual(manifest.rules.paths.filter((p) => manifest.local.paths.includes(p)), []);
});

test("kit: the rules check reads its list from the manifest, not from its own copy", () => {
  const guard = fs.readFileSync(".github/scripts/rules-guard.mjs", "utf8");
  assert.match(guard, /kit\.manifest\.json/);
  for (const p of manifest.rules.paths) assert.ok(!guard.includes(`"${p}"`) || p === SCRIPTS, `${p} is listed in rules-guard.mjs itself`);
  assert.match(fs.readFileSync(".github/workflows/rules.yml", "utf8"), /\/kit\.manifest\.json/, "the workflow must check out the manifest");
});

test("kit: the rules check fires on known rule changes, and stays quiet otherwise", async () => {
  const { ruleChanges } = await import("../.github/scripts/rules-match.mjs");
  const rules = manifest.rules.paths;
  const pr = (...names: string[]) => names.map((filename) => ({ filename, status: "modified" }));
  for (const f of ["test/architecture.test.ts", "tsconfig.base.json", "tsconfig.json", ".github/workflows/ci.yml", ".github/scripts/rules-guard.mjs", ".claude/settings.json", "kit.manifest.json"])
    assert.equal(ruleChanges(rules, pr(f), false).length, 1, `${f} must count as a rule change`);
  assert.equal(ruleChanges(rules, [{ filename: "src/x.ts", previous_filename: "tsconfig.base.json", status: "renamed" }], false).length, 1, "renaming a rule file away is a rule change");
  assert.equal(ruleChanges(rules, pr("package.json"), true).length, 1, "changed scripts are a rule change");
  assert.deepEqual(ruleChanges(rules, pr("package.json", "src/framework/harness/cycle.ts", "src/loops/digest/tsconfig.json", "README.md", "test/kit.test.ts"), false), []);
});
