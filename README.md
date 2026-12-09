# agent-loop-kit

[日本語](README.ja.md)

A template for **agent loops**: programs that keep running, look at something on a schedule, and ask an AI for judgment only when there is something to judge. The AI is your choice: **Claude, OpenAI, Gemini, or a local / OpenAI-compatible model**, picked on first run.

The idea is a harness around the AI: **the AI decides what to say; code decides when to run, what is allowed, where to stop and what to remember.** Checking whether there is work is plain code, so **running the loop itself costs nothing in AI usage**. Cost grows with the work actually done, not with how often the loop checks.

It comes with a small sample loop (`digest`) that shows every part in use.

## Why use this kit

Two reasons: the harness does what asking an AI cannot, and it does it for whichever AI you choose.

### Why not just ask an AI to loop?

You can ask an AI agent to "check this folder every 15 minutes and tell me what changed". The difference is that what you would only be *asking* the AI to respect is *enforced by code* here. It matters when a loop runs for a long time with nobody watching.

| | A loop you ask an AI to run | A loop on this kit |
|---|---|---|
| **What it may do** | "Only read this folder" is a request. | The agent gets read-only tools limited to the folders you name; anything else is denied, whichever AI it is. |
| **Cost and runaways** | The only real cap is your plan's usage limit. | Per-run cost cap, daily cap, turn limit and timeout. It backs off on failure, pauses itself after repeated failures, and refuses to run twice. |
| **Memory** | Relies on the conversation; a long one gets summarized and forgets. | Kept in files: what was seen, what it cost, every result. Survives restarts. |
| **Cost when nothing is new** | Every check spends tokens. | Checking is plain code. **The AI is called only when there is work.** |
| **Consistency** | Affected by your settings and the conversation so far. | Each run is a fresh agent with no personal settings, and its output must match a schema. |

Asking an AI directly is the better choice for one-off jobs or when the procedure changes all the time. This kit improves what is *around* the judgment (safety, cost, records, reliability), not the judgment itself.

### Any AI, the same loops and harness

The harness is not tied to whichever AI is popular this year. **Whichever AI you choose, you get the same loops and the same harness.**

- **Loops do not know which AI runs them.** A loop calls only `runAgent`. Switching from Claude to OpenAI, Gemini or a local model is a setting (`agent-loop-kit setup`, or `"ai"` in one loop's config), not a code change.
- **The harness belongs to the kit, not to the AI.** What the AI may read, the turn / cost / time limits, the answer's schema, the daily cap, the lock, the schedule with backoff and auto-pause: all of it is enforced by the kit's code, the same way for every AI. A weaker or newer model cannot loosen it.
- **Your loops outlive your choice of AI.** When a better or cheaper model appears, or a provider changes its terms, you switch the setting and keep your loops, their state and their records.
- **Mix them.** One loop can use a strong paid model while another runs on a free local one, each with its own budget.
- **Adding an AI touches one place.** An SDK that only talks needs one small adapter in `framework/harness/ai/` (send the conversation, return the next message and token usage); the tools, walls and exits are reused as they are. Anything with an OpenAI-compatible API (Ollama, LM Studio, vLLM, OpenRouter and the many models behind it) works already.

What this does **not** promise:

- **Safety, not success.** The harness keeps any model inside its walls and limits, but a model that is poor at using tools or at following a schema will just hit those limits without producing a result. How good the results are still depends on the AI you choose.
- **Only reading for now.** The only tools are read-only. A loop that needs to write files, run commands or use the web needs those tools added to the framework, for Claude (SDK settings) and for the others (the kit's tools).
- **Small differences remain.** Claude uses its SDK's own read tools; the others use the kit's. Both are read-only and limited to the same folders, but their output is not identical.
- **SDKs still change.** The kit depends on each provider's SDK; when one changes, its adapter (one file) has to follow.
- **Costs use your prices.** For OpenAI, Gemini and compatible endpoints, cost is tokens × the prices you enter; wrong prices mean wrong caps.

## Choosing the AI

On the first run, `agent-loop-kit` asks which AI to use; change it any time with `agent-loop-kit setup`, and see the current choice with `agent-loop-kit ai`. The choice is saved in `~/.config/agent-loop-kit/ai.json` and shared by every loop; a loop can override it (`"ai"` in its config).

| Choice | SDK | Key | Cost |
|---|---|---|---|
| Claude | [Claude Agent SDK](https://docs.claude.com/en/api/agent-sdk/overview) | `ANTHROPIC_API_KEY`, or the Claude Code login when it is not set | reported by the SDK |
| OpenAI | [`openai`](https://github.com/openai/openai-node) (Chat Completions) | `OPENAI_API_KEY` | tokens × the prices you enter in setup |
| Gemini | [`@google/genai`](https://github.com/googleapis/js-genai) | `GEMINI_API_KEY` | tokens × the prices you enter in setup (thinking counts as output) |
| Local / compatible (Ollama, LM Studio, OpenRouter, vLLM ...) | `openai` with your endpoint URL | optional, from an environment variable you name | tokens × your prices (0 for a local model) |

- **Keys are never asked for or stored.** Set them in your environment (e.g. `~/.zshrc`). Setup tells you which variable is missing.
- **Models are picked from the provider's own list** (fetched with your key), so no model names are built in.
- **Prices are asked, not built in**, because they change. Without prices the cost caps cannot work, so a paid model will not run until they are set.

**The same harness for every AI.** Claude's SDK comes with its own agent loop and tools, so the kit configures them (read-only tools limited by path rule, no settings files, nothing else allowed). The OpenAI and Gemini SDKs only talk, so the kit runs the agent loop itself (`framework/harness/ai/loop.ts`) and gives the model its own read-only tools (`list_files`, `read_file`, `grep` in `ai/tools.ts`). Every path is resolved, symlinks included, and refused if it leaves the allowed folders. There is no tool that writes, runs commands or uses the network. Turns, cost and time are counted by the kit, and the answer is accepted only through a `submit_result` tool whose arguments must match the schema.

## What is in the framework

`src/framework/` knows nothing about any loop. Each part has one harness role:

| Part | File | Role |
|---|---|---|
| `runAgent` | `harness/agent.ts` | One AI call, whichever AI is chosen, with **walls** (read-only access to the folders in `read`, nothing else), **exits** (turns, budget, timeout) and a **contract** (the answer must parse with a zod schema). |
| providers | `harness/ai/` | `claude.ts` (Agent SDK), `openai.ts` (OpenAI and compatible), `gemini.ts`, plus the kit's own agent loop (`loop.ts`) and read-only tools (`tools.ts`) for the SDKs that only talk. |
| AI settings | `harness/ai/settings.ts` | `ai.json`, which key each provider needs, and what is still missing before it can run. |
| `runSetup` | `app/setup.ts` | The first-run / `setup` questions. |
| `registerLoop` | `app/loop-commands.ts` | The commands every loop has: `run`, `list`, `remove`, `resume`, `watch`. A loop adds only `add`. |
| `runLoopCycle` | `harness/cycle.ts` | One cycle in a fixed order: look → find work → nothing? stop ($0) → slot → daily cap → AI → record cost → verify → deliver → remember what was seen. A loop supplies the steps (`look`, `findWork`, `act`, `deliver`, and optionally `verify`: code checks on the AI's answer) and cannot skip the rest. A rejected answer is paid for, not delivered, and retried next cycle. |
| sensors | `harness/sensors/` | Ready-made `look` / `findWork` pairs: `folder.ts` (files added, modified, removed) and `command.ts` (a command's output and the lines that came and went). |
| `runScheduler` | `harness/scheduler.ts` | Runs each target on its own interval; checks everything on start; exponential backoff on failure; auto-pause after 5 failures in a row; one target failing never stops the others. |
| `recordCost` / `costToday` | `harness/budget.ts` | A spending ledger per loop, for a daily cap that holds across restarts. |
| `createLimiter` | `harness/limiter.ts` | Caps how many expensive steps run at once, without slowing down the cheap checks. |
| `acquireLock` | `harness/lock.ts` | One running copy per loop; stale locks from crashes are replaced. |
| `readJson` / `writeJsonAtomic` / `appendJsonl` | `harness/store.ts` | State that survives crashes (atomic writes) and an append-only trace. |
| `loopHome` | `infra/home.ts` | Each loop's own config / state / cache folders, derived from its name. |
| `APP` / `HOME_ENV` | `infra/app.ts` | The app's name and home variable, read from `kit.json`. |
| `run` / `git` | `infra/exec.ts` | Commands without a shell, with timeouts. |
| `notify` | `infra/notify.ts` | macOS notifications (silent elsewhere). |
| `parseDuration` / `hhmm` | `infra/duration.ts` | `30s` / `15m` / `1h`, and times for log lines. |

## The sample loop: `digest`

Watches folders you register and, when files change, has the AI read them and write a short digest.

```
look at the folder (code, free) ─▶ nothing changed? stop, $0
        │ changed
        ▼
under today's cap? ─▶ wait for a free slot ─▶ the AI reads the changed files (read-only, this folder only)
        ─▶ record the cost ─▶ save the digest (Markdown) ─▶ notify ─▶ remember the new file list
```

- The first look only remembers the file list; it does not summarize everything.
- The file list is saved only after a digest is written, so a failed or capped run is retried next time instead of losing those changes.
- `.git`, `node_modules`, `dist` and similar folders are skipped.
- A digest that describes a file which did not change is rejected (`verifyDigest`): code catches what the AI made up, at no cost.
- The loop itself is small: it gives `runLoopCycle` the folder sensor, the AI call, the check and the delivery (`app/cycle.ts`), and the order above comes from the framework.

## Requirements

- Node.js 26 or later (`.nvmrc` selects Node 26)
- One AI to use (see [Choosing the AI](#choosing-the-ai)). For Claude without `ANTHROPIC_API_KEY`, the account Claude Code is logged into is used and usage counts against that plan; the dollar amounts shown are then API-price estimates.

## Install and try it

```sh
cd agent-loop-kit
nvm use
npm ci && npm run build && npm link   # makes the `agent-loop-kit` command available

agent-loop-kit setup           # choose the AI (also asked automatically on the first run)
agent-loop-kit digest add notes ~/notes --interval 15m
agent-loop-kit digest run      # first look: remembers the files
# ...edit something in ~/notes...
agent-loop-kit digest run      # summarizes what changed
agent-loop-kit digest watch    # keep running (Ctrl-C to stop)
```

Other commands: `digest list`, `digest remove <name>`, `digest resume <name>` (lift an auto-pause).

`npm link` installs the command for the active Node version only. If your shell switches Node versions per directory, link it into a folder on your PATH instead: `ln -s "$PWD/dist/cli.js" ~/.local/bin/agent-loop-kit`.

Configuration lives in `~/.config/agent-loop-kit/loops/digest/config.json`:

```json
{
  "targets": { "notes": { "dir": "/Users/you/notes", "interval": "15m", "enabled": true } },
  "language": "English",
  "ai": { "provider": "gemini", "model": "<a model name>", "pricing": { "inputPerMTok": 0.1, "outputPerMTok": 0.4 } },
  "maxConcurrentRuns": 1,
  "dailyCostCapUsd": 2,
  "limits": { "maxCostPerRunUsd": 0.3, "maxTurns": 20, "timeoutMinutes": 5 }
}
```

`ai` is optional: leave it out to use the AI chosen in setup. Digests are saved under `~/.local/state/agent-loop-kit/loops/digest/digests/<name>/`, with the AI that wrote each one.

## Starting your own project from this template

1. Make a copy: "Use this template" on GitHub, or clone it (without `node_modules` and `dist`).
2. Rename the app in `kit.json` (`app`: the command name and the folder under `~/.config`, `~/.local/state` and `~/.cache`; `homeEnv`: the variable that moves those folders) and in `package.json` (`name`, and the key under `bin`). Nothing in `src/framework/` needs to change, so later updates of the framework can be taken over as they are.
3. Create your loop with `npm run new-loop` (see [Adding a loop](#adding-a-loop)). Keep `loops/digest/` as a reference until then, then delete it: its folder, `test/digest.test.ts`, its entries in `src/tsconfig.json`, and its two lines in `src/cli.ts`. Keep the `// new-loop:` comments in `src/cli.ts`; the generator adds loops there.

### Taking over updates of the kit

```sh
npm run kit:update -- --dry-run   # what would change
npm run kit:update                # take it over, then npm install and npm test
```

Your copy does not have to share git history with the kit. `kit:update` works file by file, comparing three versions: the kit as you last took it (recorded in `kit.json`; on the first run it is found by matching your files against the kit's history), your file, and the kit now.

- A file you did not change becomes the kit's new version. A file the kit did not change stays as you have it.
- A file you both changed is merged; changes to the same lines are left with conflict markers and listed.
- Your own files are never touched: those listed under `local` in `kit.manifest.json` (README, `LICENSE`, `kit.json`, `src/loops/`, ...). A sample you deleted is not brought back, and parts you added to `framework/` are kept.
- It refuses to run with uncommitted changes, so the whole update can be reviewed with `git diff` and undone with git.

An update may change rule files (the architecture tests, CI, ...). Put it in a pull request: the `rules` check will list them, and you add the `rules-change` label after reviewing them. A project made before `kit:update` existed can run the kit's copy once: `npx tsx <a clone of the kit>/tools/kit-update.ts`.

## Architecture: the framework and loops

```
src/
├── cli.ts                  entry point; each loop registers its own command group
├── framework/              reusable for any loop; knows nothing about any loop
│   ├── infra/              exec, notify, home (each loop's folders), duration
│   ├── harness/            agent, ai/ (providers, agent loop, tools, settings),
│   │                       cycle, sensors/ (folder, command),
│   │                       scheduler, budget, limiter, lock, store
│   └── app/                setup (choosing the AI), loop-commands
└── loops/
    └── digest/             the sample loop
        ├── infra/          config, paths
        ├── harness/        summarize (the AI call), digests (trace)
        └── app/            cycle (the loop's four steps), commands
tools/new-loop.ts           npm run new-loop: generates a loop from templates/ (not part of the app)
AGENTS.md                   how a coding agent creates a loop with you (CLAUDE.md and .claude/skills point to it)
```

### Dependency rules

```
cli.ts ──▶ loops/<name>/ ──▶ framework/
inside each:  app ──▶ harness ──▶ infra
```

1. `framework/` never depends on a loop, and uses only `node:*`, the AI SDKs (Claude Agent SDK, `openai`, `@google/genai`) and zod.
2. A loop never depends on another loop.
3. Layers depend downward only: `app` → `harness` → `infra`. A loop's layer may use framework layers at the same level or below.
4. Nothing depends on `cli.ts`.

These are enforced, not just documented. Every layer folder is its own TypeScript project (`tsconfig.json` with `composite`), and its `references` list the only projects it may import. Importing anything else fails to compile (TS6307) in `npm run build`, `npm test`, `npm run dev` and in the editor. `test/architecture.test.ts` checks what the compiler cannot: that the `references` themselves follow the rules, that every file sits in a layer project, and which packages `framework/` uses.

Each loop also gets its own folders on disk, derived from its name by `loopHome(name)`:

```
~/.config/agent-loop-kit/loops/<name>/
~/.local/state/agent-loop-kit/loops/<name>/   cost-ledger.jsonl, loop.lock, schedule/<target>.json, ...
~/.cache/agent-loop-kit/loops/<name>/
```

The framework parts that touch disk (the cost ledger, the lock, the schedule) take this `LoopHome` instead of a path, so a loop cannot point them at another loop's files.

### What this buys you

- **Changes do not leak between loops.** A loop never imports another loop's code, so changing or deleting one loop cannot break another.
- **One loop running away stays inside that loop.** Each loop has its own daily budget, lock and schedule. If one loop burns through its budget or keeps failing, it is stopped by its own exits while the others keep running.
- **The framework stays reusable.** It cannot learn about any one loop, so whatever is added to it has to be generic, and every new loop starts from the same walls and exits.
- **Shortcuts fail fast, including an AI's.** When a coding agent adds a loop, the usual shortcut is to import a helper from an existing loop or to bend the framework for one case. Both fail at compile time, and the agent sees the error and fixes it before a human has to notice in review.
- **Judgment is kept apart from the interface.** `harness` cannot depend on `app`, so the logic does not depend on the terminal UI, and the UI could be replaced by changing `app` only.

**The rules guard themselves too.** A wrong reference in any layer's `tsconfig.json` is caught by the architecture tests. What could loosen the rules is a change to the enforcers: the architecture tests, the compiler settings, the `scripts` in `package.json`, CI, or the coding agent's permissions. They are listed once, in `kit.manifest.json`, and `test/kit.test.ts` fails if the guards below drift from that list. A check that never fires looks the same as one that is broken, so both the architecture tests and the `rules` check are also fed known violations, and fail if one slips through. Two things stand in the way:

- **In Claude Code, it cannot happen by accident.** `.claude/settings.json` denies editing those files, and asks you before any command that runs the app (and could call a paid AI).
- **In a pull request, it cannot pass unnoticed, whoever made it.** The `rules` check (`.github/workflows/rules.yml`) fails when a pull request touches them, until the owner adds the `rules-change` label. It runs the copy on the main branch (`pull_request_target`), so a pull request cannot switch it off for itself.

What the rules do **not** catch: copying code from another loop, and loop-specific ideas written into the framework without importing anything. Those still need review. The Claude Code walls do not cover shell commands that edit files, or other agents; the `rules` check covers every pull request. External limits (API rate limits, the Claude plan's usage limits) are shared between loops.

### Adding a loop

**Generate it.** `npm run new-loop` asks a few questions: the name, one line about the loop, what it watches, what the AI should do when something changed, how often, and the spending caps. It then writes:

- `src/loops/<name>/` with `infra`, `harness` and `app`, each with its `tsconfig.json` and the right `references`
- `test/<name>.test.ts`: tests with a fake AI (the first look and an unchanged target never call the AI; a change calls it once and is paid for; a failed run is retried; the daily cap holds)
- the loop's entries in `src/tsconfig.json` and `src/cli.ts`

What it watches is one of two sources:

- `folder`: files in a folder. The AI may read files in that folder and nothing else.
- `command`: the output of a command, run without a shell. Anything a CLI can print fits: a web page (`curl -s URL`), GitHub (`gh api ...`), a database (`sqlite3`), a log (`tail`). The AI sees the output in its prompt and gets no file access.

No AI is involved in generating: the same answers always give the same files, and the result compiles and passes every test right away (`test/new-loop.test.ts` checks this on a copy of the repository). What is left to you is in `harness/ask.ts`: the prompt and `Answer`, the schema the AI's answer must match. Every question is also a flag (`npm run new-loop -- --help`), so a script or an agent can run it without a terminal.

**Or let a coding agent do it with you.** Ask Claude Code, Codex, Gemini CLI, Cursor or another coding agent to "create a new loop". `AGENTS.md` tells it how: interview you one question at a time, run the generator, finish the prompt and the schema, keep `npm test` passing, and ask before any run that costs money. Claude Code reads it through `CLAUDE.md` and the `new-loop` skill. The dependency rules are what keep an agent honest here: shortcuts such as importing from another loop fail to compile, and the agent sees the error.

**What every loop follows**, generated or not:

1. Decide whether there is work with plain code, and call the AI only when there is. `findWork` returns `null` for nothing, and that cycle costs $0.
2. Check the AI's answer in code wherever you can (`verify`; generated loops start with `verifyAnswer` in `harness/ask.ts`). The schema says what shape an answer has; `verify` can say whether it fits the work, for free.
3. Call the AI only through `runAgent`, with a zod schema as the contract, explicit `maxTurns`, `maxBudgetUsd` and `timeoutMs`, and only the folders it must read in `read` (empty if it needs none). Do not import an AI SDK in a loop: that would bypass the harness and tie the loop to one AI.
4. If something you need is generic, add it to `framework/` without any knowledge of your loop (a new sensor goes in `framework/harness/sensors/`). Do not import from or copy another loop.
5. Run `npm test`. It compiles every project and runs the architecture tests.

## Development

```sh
npm run typecheck   # tsc -b: compiles every project and enforces the dependency rules
npm test            # tsc -b, then node:test via tsx
npm run dev -- digest list
npm run new-loop    # create a loop (see "Adding a loop")
npm run kit:update  # take over the kit's newer version (see "Taking over updates of the kit")
```

Tests set the `homeEnv` variable from `kit.json` (`AGENT_LOOP_KIT_HOME=<dir>`) so they never touch your real folders. They call no real AI: a scripted fake model checks the walls and exits, and the real `openai` and `@google/genai` SDKs are pointed at a local fake server to check the requests they send.

### Keeping the SDKs up to date

[Dependabot](https://docs.github.com/en/code-security/dependabot) (`.github/dependabot.yml`) opens pull requests for new versions once the repository is on GitHub, and CI (`.github/workflows/ci.yml`) builds and tests each one.

- Checked weekly. A release is picked up only after it has been out for 3 days, since most broken or malicious releases are pulled by then.
- Minor and patch updates of the AI SDKs (Claude Agent SDK, `openai`, `@google/genai`) come together in one pull request. Major updates come one by one, since that is where an adapter in `framework/harness/ai/` may have to change.
- A breaking change shows up as a red check: the build type-checks every use of the SDKs, and the fake-server tests check the requests the `openai` and `@google/genai` SDKs actually send.
- What CI cannot check is whether a real model still behaves the same. After a major SDK update, run one loop against the real AI before merging.

## License

MIT
