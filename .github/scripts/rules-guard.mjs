// Fails a pull request that changes the rules themselves, unless the owner has
// added the "rules-change" label. The dependency rules are enforced by the
// compiler and test/architecture.test.ts; this guards those enforcers, which a
// pull request (or a coding agent) could otherwise loosen together with the
// code that breaks them.
//
// Run by .github/workflows/rules.yml on pull_request_target: the copy on the
// base branch runs, so a pull request cannot change this check for itself.
// Nothing from the pull request is checked out or run; its changes are read
// through the API.

import { execFileSync } from "node:child_process";
import fs from "node:fs";

const LABEL = "rules-change";

// The list of rule files is kit.manifest.json, read from the base branch like this script.
const manifest = JSON.parse(fs.readFileSync(new URL("../../kit.manifest.json", import.meta.url), "utf8"));
const RULES = manifest.rules.paths;
const SCRIPTS = "package.json:scripts";
const matches = (pattern, file) => (pattern.endsWith("/**") ? file.startsWith(pattern.slice(0, -2)) : file === pattern);
const ruleFor = (file) => RULES.find((p) => p !== SCRIPTS && matches(p, file));

const { REPO, PR, BASE_SHA, HEAD_SHA } = process.env;
const labels = JSON.parse(process.env.LABELS || "[]");
const gh = (args) => execFileSync("gh", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });

const files = JSON.parse(gh(["api", "--paginate", "--slurp", `repos/${REPO}/pulls/${PR}/files`])).flat();

const hits = [];
for (const f of files) {
  for (const name of [f.filename, f.previous_filename].filter(Boolean)) {
    const rule = ruleFor(name);
    if (rule) hits.push(`${name} (${f.status}), listed as ${rule} in kit.manifest.json`);
  }
}

// package.json changes all the time (dependency updates); only its scripts decide what `npm test` runs.
if (RULES.includes(SCRIPTS) && files.some((f) => f.filename === "package.json")) {
  const scripts = (ref) => {
    try {
      const body = JSON.parse(gh(["api", `repos/${REPO}/contents/package.json?ref=${ref}`]));
      return JSON.stringify(JSON.parse(Buffer.from(body.content, "base64").toString("utf8")).scripts ?? {});
    } catch {
      return null;
    }
  };
  if (scripts(BASE_SHA) !== scripts(HEAD_SHA)) hits.push("package.json: \"scripts\" (what npm test and the build run)");
}

const allowed = labels.includes(LABEL);
const lines = hits.length
  ? [
      `## ${allowed ? "Rules changed (allowed by the label)" : "This pull request changes the rules"}`,
      "",
      ...hits.map((h) => `- ${h}`),
      "",
      allowed
        ? `Allowed because the \`${LABEL}\` label is set. Review these files as changes to the rules, not as ordinary code.`
        : `If the change to the rules is intended, the repository owner adds the \`${LABEL}\` label and this check passes. Otherwise undo the change to these files and fix the code instead.`,
    ]
  : ["## No rule files changed"];

console.log(lines.join("\n"));
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, lines.join("\n") + "\n");
if (hits.length && !allowed) process.exit(1);
