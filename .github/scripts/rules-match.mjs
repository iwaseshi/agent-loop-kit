// Which changes of a pull request touch the rules (kit.manifest.json → rules).
// Pure, so test/kit.test.ts can check that it fires on known rule changes.

export const SCRIPTS = "package.json:scripts";

export const matches = (pattern, file) => (pattern.endsWith("/**") ? file.startsWith(pattern.slice(0, -2)) : file === pattern);

/**
 * @param {string[]} rules           kit.manifest.json → rules.paths
 * @param {{filename: string, previous_filename?: string, status: string}[]} files  the pull request's changed files
 * @param {boolean} scriptsChanged   whether package.json's "scripts" differ between base and head
 * @returns {string[]} one line per rule change
 */
export function ruleChanges(rules, files, scriptsChanged) {
  const hits = [];
  for (const f of files) {
    for (const name of [f.filename, f.previous_filename].filter(Boolean)) {
      const rule = rules.find((p) => p !== SCRIPTS && matches(p, name));
      if (rule) hits.push(`${name} (${f.status}), listed as ${rule} in kit.manifest.json`);
    }
  }
  if (rules.includes(SCRIPTS) && scriptsChanged) hits.push('package.json: "scripts" (what npm test and the build run)');
  return hits;
}
