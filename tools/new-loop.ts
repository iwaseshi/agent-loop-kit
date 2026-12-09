import fs from "node:fs";
import path from "node:path";
import readline from "node:readline/promises";
import { parseArgs } from "node:util";

// `npm run new-loop`: creates a loop that compiles, passes the architecture
// tests and has its own tests, from a few answers. No AI is involved: the same
// answers always give the same files. What is left to write (what counts as
// work, what the AI is asked and must return) is marked in the files and
// described in AGENTS.md.
//
// Every question can also be given as a flag, so a coding agent can run it
// without a terminal: npm run new-loop -- --name ... --source ... --yes

const ROOT = path.resolve(import.meta.dirname, "..");
/** The app's command name (kit.json), for the help text. */
const APP = (JSON.parse(fs.readFileSync(path.join(ROOT, "kit.json"), "utf8")) as { app: string }).app;
const TEMPLATES = path.join(import.meta.dirname, "templates");
const LOOP_NAME = /^[a-z][a-z0-9-]*$/; // the same rule as loopHome()
const RESERVED = new Set(["setup", "ai", "help"]);
const SOURCES = ["folder", "command"] as const;
type Source = (typeof SOURCES)[number];

export interface Answers {
  name: string;
  description: string;
  source: Source;
  task: string;
  notify: boolean;
  interval: string;
  dailyCapUsd: number;
  runCapUsd: number;
}

const TARGET_FIELDS: Record<Source, string> = {
  folder: `  /** The folder to watch. The AI may read files in it, and nothing else. */
  dir: z.string(),`,
  command: `  /** The command whose output to watch, as separate words (run without a shell). */
  command: z.array(z.string()).min(1),
  /** Folder to run it in. */
  cwd: z.string().optional(),`,
};

const pascal = (name: string) => name.split("-").map((p) => p[0].toUpperCase() + p.slice(1)).join("");

export function validate(a: Answers, root = ROOT): string[] {
  const problems: string[] = [];
  if (!LOOP_NAME.test(a.name)) problems.push(`name: use lowercase letters, digits and - (starting with a letter), got "${a.name}"`);
  else if (RESERVED.has(a.name)) problems.push(`name: "${a.name}" is a built-in command`);
  else if (fs.existsSync(path.join(root, "src", "loops", a.name))) problems.push(`name: src/loops/${a.name} already exists`);
  if (!SOURCES.includes(a.source)) problems.push(`source: one of ${SOURCES.join(", ")}`);
  if (!a.description.trim()) problems.push("description: one line about what the loop does");
  if (!a.task.trim()) problems.push("task: what the AI should do when there is something new");
  if (!/^\d+(s|m|h)$/.test(a.interval)) problems.push(`interval: e.g. 30s, 15m, 1h; got "${a.interval}"`);
  for (const [k, v] of [["daily-cap", a.dailyCapUsd], ["run-cap", a.runCapUsd]] as const) if (!(v > 0)) problems.push(`${k}: a positive amount in USD`);
  if (a.runCapUsd > a.dailyCapUsd) problems.push("run-cap: cannot be more than daily-cap");
  return problems;
}

/** The files to create (path relative to the repo → content). */
export function render(a: Answers): Map<string, string> {
  const fill = (text: string) =>
    text
      .replaceAll("__ANSWER__", fs.readFileSync(path.join(TEMPLATES, "common/harness/answer.tmpl"), "utf8").trimEnd())
      .replaceAll("__TARGET_FIELDS__", TARGET_FIELDS[a.source])
      .replaceAll("__loop__", a.name)
      .replaceAll("__Loop__", pascal(a.name))
      .replaceAll("__DESCRIPTION__", JSON.stringify(a.description.trim()))
      .replaceAll("__TASK__", JSON.stringify(a.task.trim()))
      .replaceAll("__INTERVAL__", JSON.stringify(a.interval))
      .replaceAll("__DAILY_CAP__", String(a.dailyCapUsd))
      .replaceAll("__RUN_CAP__", String(a.runCapUsd))
      .replaceAll("__NOTIFY__", String(a.notify));

  const out = new Map<string, string>();
  for (const dir of ["common", a.source]) {
    const base = path.join(TEMPLATES, dir);
    for (const file of fs.readdirSync(base, { recursive: true, encoding: "utf8" })) {
      if (!file.endsWith(".tmpl") || file.endsWith("answer.tmpl")) continue;
      const rel = file.slice(0, -".tmpl".length);
      const target = rel === "test.ts" ? `test/${a.name}.test.ts` : `src/loops/${a.name}/${rel}`;
      const content = fill(fs.readFileSync(path.join(base, file), "utf8"));
      const left = content.match(/__[A-Za-z_]+__/);
      if (left) throw new Error(`template ${dir}/${file} has an unknown placeholder ${left[0]}`);
      out.set(target.split(path.sep).join("/"), content);
    }
  }
  return out;
}

const CLI_IMPORTS = "// new-loop: imports of loops go above this line.";
const CLI_REGISTER = "// new-loop: loops register above this line.";

/** src/tsconfig.json and src/cli.ts with the new loop added. */
export function wire(a: Answers, root = ROOT): Map<string, string> {
  const tsconfigFile = path.join(root, "src", "tsconfig.json");
  const tsconfig = fs.readFileSync(tsconfigFile, "utf8");
  const end = tsconfig.lastIndexOf("}\n  ]");
  if (end < 0) throw new Error("src/tsconfig.json: could not find the end of \"references\"");
  const refs = ["infra", "harness", "app"].map((l) => `    { "path": "loops/${a.name}/${l}" }`).join(",\n");
  const nextTsconfig = `${tsconfig.slice(0, end)}},\n${refs}\n  ]${tsconfig.slice(end + "}\n  ]".length)}`;

  const cliFile = path.join(root, "src", "cli.ts");
  const cli = fs.readFileSync(cliFile, "utf8");
  if (!cli.includes(CLI_IMPORTS) || !cli.includes(CLI_REGISTER)) throw new Error(`src/cli.ts: the marker comments are missing ("${CLI_IMPORTS}" and "${CLI_REGISTER}")`);
  const fn = `register${pascal(a.name)}`;
  const nextCli = cli
    .replace(CLI_IMPORTS, `import { register as ${fn} } from "./loops/${a.name}/app/commands.js";\n${CLI_IMPORTS}`)
    .replace(CLI_REGISTER, `${fn}(program);\n${CLI_REGISTER}`);

  return new Map([
    ["src/tsconfig.json", nextTsconfig],
    ["src/cli.ts", nextCli],
  ]);
}

// ---- asking -----------------------------------------------------------------

const HELP = `Create a new loop.

  npm run new-loop                      asks each question
  npm run new-loop -- [flags] [--yes]   flags answer them; --yes takes the defaults for the rest

  --name <name>          loop name: lowercase letters, digits and - (also the command: ${APP} <name>)
  --description <text>   one line about what the loop does
  --source <kind>        what it watches:
                           folder   files in a folder (the AI may read them)
                           command  the output of a command: curl, gh api, sqlite3, ... (the AI sees the output)
  --task <text>          what the AI should do when something changed
  --interval <dur>       how often to look (default 15m)
  --daily-cap <usd>      spending cap per day (default 1)
  --run-cap <usd>        spending cap per AI run (default 0.2)
  --notify / --no-notify desktop notification for each answer (default: notify)
`;

async function collect(argv: string[]): Promise<Answers | null> {
  const { values: v } = parseArgs({
    args: argv,
    allowNegative: true,
    options: {
      name: { type: "string" },
      description: { type: "string" },
      source: { type: "string" },
      task: { type: "string" },
      interval: { type: "string" },
      "daily-cap": { type: "string" },
      "run-cap": { type: "string" },
      notify: { type: "boolean" },
      yes: { type: "boolean", short: "y" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (v.help) {
    console.log(HELP);
    return null;
  }

  const interactive = process.stdin.isTTY && !v.yes;
  const rl = interactive ? readline.createInterface({ input: process.stdin, output: process.stdout }) : undefined;
  const missing: string[] = [];
  const get = async (flag: string, given: string | undefined, question: string, fallback?: string): Promise<string> => {
    if (given !== undefined) return given;
    if (rl) {
      const ans = (await rl.question(`${question}${fallback !== undefined ? ` [${fallback}]` : ""}: `)).trim();
      return ans || fallback || "";
    }
    if (fallback !== undefined) return fallback;
    missing.push(`--${flag}`);
    return "";
  };

  try {
    if (rl) console.log("New loop. Press Enter to take the value in [brackets].\n");
    const name = await get("name", v.name, "Name (lowercase, digits, -; also the command name)");
    const description = await get("description", v.description, "One line: what does the loop do?");
    const source = await get("source", v.source, "What does it watch? folder = files in a folder, command = the output of a command (curl, gh api, ...)", "folder");
    const task = await get("task", v.task, "When something changed, what should the AI do? (e.g. \"summarize what changed and flag anything risky\")");
    const interval = await get("interval", v.interval, "How often to look", "15m");
    const dailyCap = await get("daily-cap", v["daily-cap"], "Spending cap per day, USD", "1");
    const runCap = await get("run-cap", v["run-cap"], "Spending cap per AI run, USD", "0.2");
    const notify = v.notify ?? (rl ? !/^n/i.test(await get("notify", undefined, "Desktop notification for each answer? (y/n)", "y")) : true);
    if (missing.length) throw new Error(`missing: ${missing.join(", ")} (no terminal to ask in; see npm run new-loop -- --help)`);
    return { name, description, source: source as Source, task, notify, interval, dailyCapUsd: Number(dailyCap), runCapUsd: Number(runCap) };
  } finally {
    rl?.close();
  }
}

async function main(): Promise<void> {
  const a = await collect(process.argv.slice(2));
  if (!a) return;
  const problems = validate(a);
  if (problems.length) throw new Error(`cannot create the loop:\n${problems.map((p) => `  - ${p}`).join("\n")}`);

  const files = render(a);
  const wired = wire(a);
  for (const [rel, content] of [...files, ...wired]) {
    const file = path.join(ROOT, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  }

  console.log(`\nCreated the "${a.name}" loop:`);
  for (const rel of files.keys()) console.log(`  + ${rel}`);
  for (const rel of wired.keys()) console.log(`  ~ ${rel}`);
  console.log(`
Next:
  1. npm test                                   compiles everything and runs the tests, including test/${a.name}.test.ts
  2. Edit src/loops/${a.name}/harness/ask.ts     the task, the prompt and Answer (what the AI must return)
  3. npm run dev -- ${a.name} add ...            register a target (see: npm run dev -- ${a.name} add --help)
  4. npm run dev -- ${a.name} run                one cycle now; the first one only remembers what it sees
With a coding agent, ask it to finish the loop: AGENTS.md tells it how.`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  main().catch((e) => {
    console.error((e as Error).message);
    process.exit(1);
  });
}
