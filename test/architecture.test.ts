import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";

// Dependency rules for src/:
//
//   cli.ts ──▶ loops/<name>/ ──▶ framework/
//
// 1. framework/ never depends on loops/ (it must not know any loop).
// 2. A loop never depends on another loop.
// 3. Layers depend downward only: app ──▶ harness ──▶ infra. A loop's layer may
//    use framework layers at the same level or below.
// 4. Nothing depends on cli.ts.
//
// The compiler enforces these: every layer folder is a TypeScript project
// (tsconfig.json, composite), and importing from a project that is not in its
// "references" fails with TS6307. These tests guard what the compiler cannot:
// that the "references" themselves follow the rules, that every file belongs
// to a project, and which npm packages framework/ may use.

const SRC = path.resolve("src");
const LAYERS = ["infra", "harness", "app"]; // lower index = lower layer
const FRAMEWORK_PACKAGES = ["@anthropic-ai/claude-agent-sdk", "openai", "@google/genai", "zod", "commander"];

const rel = (p: string) => path.relative(SRC, p) || ".";

function walk(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
}

/** "framework" / "loops/<name>" / "cli", plus the layer. */
function locate(dirRel: string): { unit: string; layer?: string } {
  const parts = dirRel.split(path.sep);
  if (parts[0] === "framework") return { unit: "framework", layer: parts[1] };
  if (parts[0] === "loops") return { unit: `loops/${parts[1]}`, layer: parts[2] };
  return { unit: "cli" };
}

/** tsconfig.json may contain comments. */
function readTsconfig(file: string): { references?: { path: string }[] } {
  const text = fs.readFileSync(file, "utf8").replace(/^\s*\/\/.*$/gm, "");
  return JSON.parse(text);
}

const projects = walk(SRC)
  .filter((f) => path.basename(f) === "tsconfig.json")
  .map((f) => ({ dir: rel(path.dirname(f)), refs: (readTsconfig(f).references ?? []).map((r) => rel(path.resolve(path.dirname(f), r.path))) }));

function allowed(from: string, to: string): string | null {
  const a = locate(from);
  const b = locate(to);
  if (b.unit === "cli") return "nothing may depend on the entry point: move what you need out of cli.ts into the loop or into framework/";
  if (a.unit === "cli") return null;
  if (a.unit === "framework" && b.unit !== "framework") return "framework/ must not depend on a loop: make the framework part generic (take what it needs as a parameter), or move the code into the loop";
  if (b.unit.startsWith("loops/") && a.unit !== b.unit) return "loops must not depend on each other: move the shared part into framework/, written without knowledge of either loop (do not copy it)";
  const la = LAYERS.indexOf(a.layer!);
  const lb = LAYERS.indexOf(b.layer!);
  if (a.unit === b.unit ? lb >= la : lb > la) return `${a.layer} must not depend on ${b.unit}/${b.layer} (layers: ${LAYERS.slice().reverse().join(" → ")}): move the code down to a lower layer, or pass what it needs in as a parameter`;
  return null;
}

test("architecture: tsconfig references follow the dependency rules", () => {
  const bad = projects.flatMap((p) => p.refs.map((r) => [p.dir, r, allowed(p.dir, r)] as const).filter(([, , why]) => why).map(([a, b, why]) => `${a} → ${b}: ${why}`));
  assert.deepEqual(bad, [], "fix the import, not the references: see the reason after each entry");
});

test("architecture: every source file belongs to a layer project", () => {
  const projectDirs = new Set(projects.map((p) => p.dir));
  const misplaced = walk(SRC)
    .filter((f) => f.endsWith(".ts"))
    .map(rel)
    .filter((f) => {
      if (f === "cli.ts") return false;
      const { unit, layer } = locate(path.dirname(f));
      const dir = unit === "framework" ? `framework/${layer}` : `${unit}/${layer}`;
      return !layer || !LAYERS.includes(layer) || !projectDirs.has(dir.split("/").join(path.sep));
    });
  assert.deepEqual(misplaced, [], "put each file under framework/<layer>/ or loops/<name>/<layer>/, and give a new layer folder its tsconfig.json");
});

/** Packages a piece of code imports that framework/ may not use. */
function disallowedImports(code: string): string[] {
  const re = /(?:\bfrom\s*|\bimport\s*\(\s*|^\s*import\s+)["']([^"'.][^"']*)["']/gm;
  return [...code.matchAll(re)]
    .map((m) => m[1])
    .filter((spec) => {
      const pkg = spec.startsWith("@") ? spec.split("/").slice(0, 2).join("/") : spec.split("/")[0];
      return !spec.startsWith("node:") && !FRAMEWORK_PACKAGES.includes(pkg);
    });
}

test("architecture: framework/ uses only node:* and its allowed packages", () => {
  const bad = walk(path.join(SRC, "framework"))
    .filter((f) => f.endsWith(".ts"))
    .flatMap((f) => disallowedImports(fs.readFileSync(f, "utf8")).map((spec) => `${rel(f)} imports "${spec}"`));
  assert.deepEqual(bad, [], "framework/ may use only node:* and FRAMEWORK_PACKAGES: use the package in a loop instead. Adding it to the list is a change to the rules, for the owner to decide");
});

// A sensor that never fires looks the same as one that is broken. These feed
// the checks above known violations and expect each to be caught.
test("architecture: the checks catch known violations", () => {
  const p = (...parts: string[]) => parts.join(path.sep);
  const violations: [string, string][] = [
    [p("framework", "harness"), p("loops", "a", "infra")], // framework depends on a loop
    [p("loops", "a", "app"), p("loops", "b", "infra")], // a loop depends on another loop
    [p("loops", "a", "infra"), p("loops", "a", "harness")], // a layer depends upward
    [p("loops", "a", "harness"), p("loops", "a", "harness")], // ... or on itself
    [p("framework", "infra"), p("framework", "harness")],
    [p("loops", "a", "harness"), p("framework", "app")], // a loop layer on a higher framework layer
    [p("loops", "a", "app"), "."], // anything on the entry point
  ];
  for (const [from, to] of violations) assert.ok(allowed(from, to), `${from} → ${to} must be refused`);
  for (const [from, to] of [
    [p("loops", "a", "app"), p("framework", "app")],
    [p("loops", "a", "harness"), p("framework", "infra")],
    [p("loops", "a", "app"), p("loops", "a", "harness")],
    [".", p("loops", "a", "app")],
  ])
    assert.equal(allowed(from, to), null, `${from} → ${to} must be allowed`);

  assert.deepEqual(disallowedImports(`import x from "lodash";\nimport { y } from "@scope/pkg/sub";\nconst z = await import("left-pad");`), ["lodash", "@scope/pkg/sub", "left-pad"]);
  assert.deepEqual(disallowedImports(`import fs from "node:fs";\nimport { z } from "zod";\nimport { a } from "./a.js";`), []);
});
