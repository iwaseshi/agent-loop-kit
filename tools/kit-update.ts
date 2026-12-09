import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";

// `npm run kit:update`: takes over the kit's newer version into a project made
// from it. Works file by file, with no shared git history needed (projects made
// with "Use this template" have none):
//
//   base   the kit as it was when this project last took it (kit.json → kit.version)
//   local  this project's file
//   next   the kit now
//
// A file this project did not change becomes the kit's new version; a file the
// kit did not change stays as it is; a file both changed is merged (git
// merge-file), and overlapping changes are left with conflict markers and
// reported. The project's own files (kit.manifest.json → local) are never touched.

export const DEFAULT_REPO = "https://github.com/iwaseshi/agent-loop-kit.git";

export interface UpdateOptions {
  /** The project to update. Default: the current folder (npm run starts in the project's root). */
  root?: string;
  /** The kit's repository (a URL or a local path). Default: kit.json → kit.repo, else DEFAULT_REPO. */
  repo?: string;
  /** Branch, tag or commit to update to. Default: the repository's default branch. */
  to?: string;
  dryRun?: boolean;
  /** Proceed with uncommitted changes. */
  force?: boolean;
  log?: (line: string) => void;
}

export interface UpdateReport {
  base: string;
  baseGuessed: boolean;
  next: string;
  updated: string[];
  added: string[];
  deleted: string[];
  merged: string[];
  conflicts: string[];
  /** Changed in the kit, but left alone here, and why. */
  kept: { file: string; why: string }[];
  packageJsonChanged: boolean;
}

type Tree = Map<string, string>; // path → blob id

const git = (args: string[], cwd?: string, input?: string) => execFileSync("git", args, { cwd, input, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });

const matches = (pattern: string, file: string) => (pattern.endsWith("/**") ? file.startsWith(pattern.slice(0, -2)) : file === pattern.replace(/:scripts$/, ""));

function readKitJson(root: string): Record<string, any> {
  return JSON.parse(fs.readFileSync(path.join(root, "kit.json"), "utf8"));
}

/** Everything a merge needs from the kit's repository, read from a bare clone. */
class Upstream {
  constructor(private dir: string) {}
  static clone(repo: string): Upstream {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kit-update-"));
    git(["clone", "--quiet", "--bare", repo, dir]);
    return new Upstream(dir);
  }
  resolve(ref: string): string {
    return git(["--git-dir", this.dir, "rev-parse", "--verify", `${ref}^{commit}`]).trim();
  }
  has(sha: string): boolean {
    return spawnSync("git", ["--git-dir", this.dir, "cat-file", "-e", `${sha}^{commit}`]).status === 0;
  }
  history(ref: string, max = 500): string[] {
    return git(["--git-dir", this.dir, "rev-list", `--max-count=${max}`, ref]).split("\n").filter(Boolean);
  }
  tree(sha: string): Tree {
    const out: Tree = new Map();
    for (const line of git(["--git-dir", this.dir, "ls-tree", "-r", "-z", sha]).split("\0").filter(Boolean)) {
      const [meta, file] = line.split("\t");
      const [, type, id] = meta.split(" ");
      if (type === "blob") out.set(file, id);
    }
    return out;
  }
  blob(id: string): Buffer {
    return execFileSync("git", ["--git-dir", this.dir, "cat-file", "blob", id], { maxBuffer: 256 * 1024 * 1024 });
  }
  json(tree: Tree, file: string): any {
    const id = tree.get(file);
    return id ? JSON.parse(this.blob(id).toString("utf8")) : undefined;
  }
  remove(): void {
    fs.rmSync(this.dir, { recursive: true, force: true });
  }
}

/** Blob ids of the project's files, computed like git does, so they compare with the kit's trees. */
function localIds(root: string, files: string[]): Map<string, string> {
  const present = files.filter((f) => fs.statSync(path.join(root, f), { throwIfNoEntry: false })?.isFile());
  const ids = present.length ? git(["hash-object", "--no-filters", "--stdin-paths"], root, present.join("\n") + "\n").trim().split("\n") : [];
  return new Map(present.map((f, i) => [f, ids[i]]));
}

/** The kit's commit this project matches best: most kit files identical; the newest wins a tie. */
function guessBase(up: Upstream, history: string[], root: string, isLocal: (f: string) => boolean): string {
  let best = { sha: history[0], score: -1 };
  for (const sha of history) {
    const tree = up.tree(sha);
    const files = [...tree.keys()].filter((f) => !isLocal(f));
    const ids = localIds(root, files);
    const score = files.filter((f) => ids.get(f) === tree.get(f)).length;
    if (score > best.score) best = { sha, score };
  }
  return best.sha;
}

export function update(opts: UpdateOptions = {}): UpdateReport {
  const root = opts.root ?? process.cwd();
  if (!fs.existsSync(path.join(root, "kit.json"))) throw new Error(`${root} has no kit.json: run this in the root of a project made from the kit`);
  const log = opts.log ?? (() => {});
  const kitJson = readKitJson(root);
  const given = opts.repo ?? kitJson.kit?.repo ?? DEFAULT_REPO;
  const repo = fs.existsSync(given) ? path.resolve(given) : given; // a local copy is recorded by its full path

  if (!opts.force && !opts.dryRun) {
    const dirty = git(["status", "--porcelain"], root).trim();
    if (dirty) throw new Error("there are uncommitted changes: commit or stash them first, so the update can be reviewed and undone with git (or pass --force)");
  }

  log(`reading the kit from ${repo}`);
  const up = Upstream.clone(repo);
  try {
    const next = up.resolve(opts.to ?? "HEAD");
    const nextTree = up.tree(next);
    const localPatterns = new Set<string>([...(up.json(nextTree, "kit.manifest.json")?.local?.paths ?? [])]);

    let base: string = kitJson.kit?.version;
    let baseGuessed = false;
    if (!base || !up.has(base)) {
      baseGuessed = true;
      const isLocal = (f: string) => [...localPatterns].some((p) => matches(p, f));
      base = guessBase(up, up.history(next), root, isLocal);
      log(`kit.json does not say which version of the kit this project has; it matches ${base.slice(0, 7)} best`);
    }
    const baseTree = up.tree(base);
    for (const p of up.json(baseTree, "kit.manifest.json")?.local?.paths ?? []) localPatterns.add(p);
    const isLocal = (f: string) => [...localPatterns].some((p) => matches(p, f));

    const report: UpdateReport = { base, baseGuessed, next, updated: [], added: [], deleted: [], merged: [], conflicts: [], kept: [], packageJsonChanged: false };
    const files = [...new Set([...baseTree.keys(), ...nextTree.keys()])].filter((f) => !isLocal(f)).sort();
    const ids = localIds(root, files);
    const write = (file: string, content: Buffer | string | null) => {
      if (opts.dryRun) return;
      const abs = path.join(root, file);
      if (content === null) fs.rmSync(abs, { force: true });
      else {
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        fs.writeFileSync(abs, content);
      }
    };

    for (const file of files) {
      const b = baseTree.get(file);
      const n = nextTree.get(file);
      const l = ids.get(file);
      if (b === n) continue; // the kit did not change it
      if (l === n) continue; // already the same as the kit's new version
      if (file === "package.json") report.packageJsonChanged = true;
      if (l === b) {
        // this project did not change it: take the kit's version
        if (n === undefined) (write(file, null), report.deleted.push(file));
        else (write(file, up.blob(n)), (b === undefined ? report.added : report.updated).push(file));
        continue;
      }
      if (l === undefined) {
        report.kept.push({ file, why: "deleted here, changed in the kit: left deleted" });
        continue;
      }
      if (n === undefined) {
        report.kept.push({ file, why: "changed here, deleted in the kit: kept your version" });
        continue;
      }
      // both changed: three-way merge
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kit-merge-"));
      try {
        const [lf, bf, nf] = ["local", "base", "next"].map((k) => path.join(tmp, k));
        fs.copyFileSync(path.join(root, file), lf);
        fs.writeFileSync(bf, b ? up.blob(b) : "");
        fs.writeFileSync(nf, up.blob(n));
        const r = spawnSync("git", ["merge-file", "-p", "-L", "this project", "-L", `kit ${base.slice(0, 7)}`, "-L", `kit ${next.slice(0, 7)}`, lf, bf, nf], { maxBuffer: 256 * 1024 * 1024 });
        if (r.status === null || r.status < 0) throw new Error(`git merge-file failed on ${file}: ${r.stderr}`);
        write(file, r.stdout);
        (r.status === 0 ? report.merged : report.conflicts).push(file);
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    }

    if (!opts.dryRun) {
      kitJson.kit = { ...(kitJson.kit ?? {}), repo, version: next };
      fs.writeFileSync(path.join(root, "kit.json"), JSON.stringify(kitJson, null, 2) + "\n");
    }
    return report;
  } finally {
    up.remove();
  }
}

// ---- command line --------------------------------------------------------------

const HELP = `Take over the kit's newer version. Run it in the project's root.

  npm run kit:update                     update to the kit's latest version
  npm run kit:update -- --dry-run        show what would change, change nothing
  npm run kit:update -- --to <ref>       a branch, tag or commit of the kit
  npm run kit:update -- --repo <url>     another copy of the kit (default: kit.json, else ${DEFAULT_REPO})
  npm run kit:update -- --force          run with uncommitted changes
  npm run kit:update -- --no-test        skip npm install / npm test afterwards

A project made before kit:update existed can run the kit's copy once:
  npx tsx <path to a clone of the kit>/tools/kit-update.ts
`;

function main(): void {
  const { values: v } = parseArgs({
    options: {
      repo: { type: "string" },
      to: { type: "string" },
      "dry-run": { type: "boolean" },
      force: { type: "boolean" },
      test: { type: "boolean", default: true },
      help: { type: "boolean", short: "h" },
    },
    allowNegative: true,
  });
  if (v.help) return console.log(HELP);

  const r = update({ repo: v.repo, to: v.to, dryRun: v["dry-run"], force: v.force, log: (l) => console.log(l) });
  const same = r.base === r.next;
  console.log(same ? `\nAlready at the kit's version ${r.next.slice(0, 7)}.` : `\n${v["dry-run"] ? "Would update" : "Updated"} from the kit's ${r.base.slice(0, 7)}${r.baseGuessed ? " (guessed)" : ""} to ${r.next.slice(0, 7)}:`);
  const list = (label: string, files: string[]) => files.length && console.log(`  ${label}:\n${files.map((f) => `    ${f}`).join("\n")}`);
  list("updated", r.updated);
  list("added", r.added);
  list("deleted", r.deleted);
  list("merged with your changes", r.merged);
  list("CONFLICTS (look for <<<<<<< and fix by hand)", r.conflicts);
  if (r.kept.length) console.log(`  left alone:\n${r.kept.map((k) => `    ${k.file}: ${k.why}`).join("\n")}`);
  if (v["dry-run"] || same) return;

  console.log("\nReview with `git diff`; undo everything with `git checkout -- . && git clean -fd`.");
  if (r.conflicts.length) {
    console.log("Resolve the conflicts, then run `npm install` and `npm test`.");
    process.exitCode = 1;
    return;
  }
  if (!v.test) return;
  const run = (cmd: string, args: string[]) => spawnSync(cmd, args, { stdio: "inherit" }).status === 0;
  if (r.packageJsonChanged && !run("npm", ["install"])) return void (process.exitCode = 1);
  if (!run("npm", ["test"])) {
    console.log("\nThe tests fail after the update. Your loops may need a change to the kit's new version; see the kit's commits for what changed.");
    process.exitCode = 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  try {
    main();
  } catch (e) {
    console.error((e as Error).message);
    process.exit(1);
  }
}
