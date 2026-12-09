# Notes for coding agents

This repository is a template for agent loops: code decides when there is work,
what the AI may touch and where to stop; the AI is called only for judgment.
Read `README.md` for the full picture. This file is what you need to work here.

## Commands

| Command | What it does |
|---|---|
| `npm test` | Compiles every project (`tsc -b`) and runs all tests. Must pass before you finish. |
| `npm run dev -- <args>` | Runs the CLI from source, e.g. `npm run dev -- digest run`. |
| `npm run new-loop -- --help` | Generates a new loop (see below). |
| `npm run kit:update` | Takes over the kit's newer version. Only when the user asks: it changes many files and may need conflicts resolved. |

## Rules

- **Dependencies:** `cli.ts → loops/<name>/ → framework/`, and inside each `app → harness → infra`. A loop never imports another loop; `framework/` never knows about a loop. The compiler enforces this: importing from a project that is not in your folder's `references` fails with TS6307. Fix the import, never the rule: a reference that breaks the rules fails `test/architecture.test.ts`, and its message says how to fix the code. Do not edit the rule files listed in `kit.manifest.json` (the architecture tests, `tsconfig.base.json`, the root `tsconfig.json`, the `scripts` in `package.json`, `.github/`, `.claude/settings.json` and the manifest itself): in Claude Code these edits are denied, and in a pull request the `rules` check fails until the owner allows it.
- **"Is there work?" is code.** A loop calls the AI only after plain code has found something to do. Idle cycles cost $0. If the user describes a judgment ("when something important happens"), split it: code detects the change, the AI judges it.
- **The AI is called only through `runAgent`** (`framework/harness/agent.ts`), with a zod schema, `maxTurns`, `maxBudgetUsd`, `timeoutMs`, and in `read` only the folders it must read (`[]` if none). Never import an AI SDK in a loop.
- **Do not loosen a wall or an exit to make something pass**: no wider `read`, no higher caps than the user agreed to, no catching and ignoring `AgentError`.
- **Spending money needs the user's yes.** Tests use a fake AI and cost nothing. A real `run` after a change calls the AI: ask first. In Claude Code, every command that runs the app asks the user anyway.

## Creating a new loop with the user

Work through these steps in order. Do not write the skeleton by hand: the generator's output compiles and passes the architecture tests, and hand-written copies drift.

### 1. Interview

Ask one question at a time, suggest a default, and keep the user's own words for the task.

1. **What should it watch?** This picks the source:
   - `folder`: files in a folder. The AI may read files in that folder and nothing else.
   - `command`: the output of a command, run without a shell. Anything a CLI can print fits: a web page (`curl -s URL`), GitHub (`gh api ...`), a database (`sqlite3 db "select ..."`), a log (`tail -n 200 file`). The AI sees the output in its prompt and gets no file access.
   - Neither fits: take the closer one, and plan to replace `look` / `findWork` in step 4.
2. **What counts as something new?** It must be decidable by code: files changed, the output changed. Anything that needs judgment goes to the AI in the next question.
3. **When there is something new, what should the AI do, and what should come back?** This becomes the task text and the fields of `Answer`.
4. **Where should results go?** Every answer is kept as a Markdown report. A desktop notification is optional. Anything else (Slack, a file elsewhere, a GitHub comment) is a change to `deliver` in step 4, and writing to an outside service needs its own confirmation step for the user.
5. **How often, and how much may it spend?** Defaults: every `15m`, `0.2` USD per AI run, `1` USD per day.
6. **Name:** lowercase letters, digits and `-`. It is also the command: `agent-loop-kit <name>`.

Then show a short summary of the answers and get a yes before generating.

### 2. Generate

```
npm run new-loop -- --name <name> --description "<one line>" --source <folder|command> \
  --task "<what the AI should do>" --interval 15m --daily-cap 1 --run-cap 0.2 [--no-notify] --yes
```

It creates `src/loops/<name>/` (infra, harness, app), `test/<name>.test.ts`, and adds the loop to `src/tsconfig.json` and `src/cli.ts`.

### 3. Check the starting point

Run `npm test`. It must pass before you change anything; if it does not, stop and report the output.

### 4. Finish the loop

Change one thing at a time and run `npm test` after each.

1. `harness/ask.ts`: the `Answer` schema (each `.describe()` is an instruction the AI sees), `buildPrompt`, and `verifyAnswer`: add every check code can make on an answer ("each file it names is one that changed", "each price it quotes is in the output"). A rejected answer is paid for and retried, so prefer checks over asking the AI to be careful. If the answer should decide whether to notify, add a field for it (e.g. `worthNotifying: z.boolean()`) and use it in `deliver`.
2. `test/<name>.test.ts`: update the fake answer to the new `Answer`, and add a test for each behavior you add.
3. Only if the source needs to differ: change `look` / `findWork` in `app/cycle.ts`. Put new sensor code in the loop's `harness/`, or in `framework/harness/sensors/` if it is generic and knows nothing about this loop. `findWork` returns `null` when there is nothing to do; that is what keeps idle cycles free.
4. Only if results go elsewhere: change `deliver` in `app/cycle.ts`. `deliver` runs after the cost is recorded; what was seen is saved only after `deliver` succeeds, so a failed delivery is retried next cycle.

### 5. Try it with the user

```
npm run dev -- <name> add --help
npm run dev -- <name> add <key> <folder>                 # folder
npm run dev -- <name> add <key> -- curl -s https://...   # command: put -- before it
npm run dev -- <name> run                                 # the first run only remembers what it sees ($0)
```

After something changes, the next `run` calls the AI and costs money: ask before running it. Show the user the report it wrote.

### 6. Report

Tell the user what was generated, what you changed and why, the `npm test` result, and what the trial run cost.
