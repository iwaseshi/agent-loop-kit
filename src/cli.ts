#!/usr/bin/env node
import readline from "node:readline/promises";
import { Command } from "commander";
import { runSetup, type SetupIO } from "./framework/app/setup.js";
import { aiProblems, describeAi, loadAiSettings } from "./framework/harness/ai/settings.js";
import { APP } from "./framework/infra/app.js";
import { register as registerDigest } from "./loops/digest/app/commands.js";
// new-loop: imports of loops go above this line.

// Entry point. Each loop registers its own command group; add yours here.

/**
 * Questions on the terminal. Lines are queued as they arrive, so answers piped
 * in all at once (scripts, tests) are not lost between questions.
 */
function terminalIO(): SetupIO & { close(): void } {
  const rl = readline.createInterface({ input: process.stdin, terminal: false });
  const lines: string[] = [];
  const waiting: ((line: string | null) => void)[] = [];
  let ended = false;
  rl.on("line", (l) => (waiting.length ? waiting.shift()!(l) : lines.push(l)));
  rl.on("close", () => {
    ended = true;
    while (waiting.length) waiting.shift()!(null);
  });
  return {
    async ask(q) {
      process.stdout.write(q);
      const line = lines.length ? lines.shift()! : ended ? null : await new Promise<string | null>((r) => waiting.push(r));
      if (line === null) throw new Error("\ninput ended before setup was finished");
      if (!process.stdin.isTTY) process.stdout.write(line + "\n"); // echo piped answers
      return line;
    },
    print: (l) => console.log(l),
    close: () => rl.close(),
  };
}

async function setup(): Promise<void> {
  const io = terminalIO();
  try {
    await runSetup(io);
  } finally {
    io.close();
  }
}

const program = new Command();
program.name(APP).description("Agent loops with a harness: the AI judges, code decides the rest").version("0.1.0");

program
  .command("setup")
  .description("choose which AI to use (Claude, OpenAI, Gemini, or a local / compatible endpoint)")
  .action(setup);

program
  .command("ai")
  .description("show which AI is used")
  .action(() => {
    const ai = loadAiSettings();
    if (!ai) return console.log(`no AI chosen yet (run: ${APP} setup)`);
    console.log(describeAi(ai));
    for (const p of aiProblems(ai)) console.log(`  still needed: ${p}`);
  });

registerDigest(program);
// new-loop: loops register above this line.

// First run: choose the AI before anything else.
// Help and version never need it, wherever they appear (e.g. `digest add --help`).
const args = process.argv.slice(2);
const first = args[0];
const asksForHelp = args.some((a) => ["help", "--help", "-h", "--version", "-V"].includes(a));
const needsAi = first !== undefined && !asksForHelp && !["setup", "ai"].includes(first);

async function main() {
  if (needsAi && !loadAiSettings()) {
    if (!process.stdin.isTTY) throw new Error(`no AI chosen yet: run \`${APP} setup\` in a terminal first`);
    console.log(`First run: choose the AI this tool will use. (Change it later with \`${APP} setup\`.)\n`);
    await setup();
    console.log("");
  }
  await program.parseAsync();
}

main().catch((e) => {
  console.error((e as Error).message);
  process.exit(1);
});
