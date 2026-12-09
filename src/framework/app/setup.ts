import { z } from "zod";
import { APP } from "../infra/app.js";
import { runAgent } from "../harness/agent.js";
import { aiProblems, apiKeyEnv, aiSettingsFile, describeAi, loadAiSettings, saveAiSettings } from "../harness/ai/settings.js";
import { PROVIDERS, type AiSettings, type Provider } from "../harness/ai/types.js";

// Choosing the AI: asked on first run and by `<app> setup`. API keys
// are not asked for or stored; the user sets them in the environment.

export interface SetupIO {
  ask(question: string): Promise<string>;
  print(line: string): void;
}

export interface SetupDeps {
  /** Model names the provider offers; throws if it cannot be reached. */
  listModels(ai: AiSettings): Promise<string[]>;
  /** One tiny request through runAgent. */
  probe(ai: AiSettings): Promise<{ costUsd: number }>;
  env: NodeJS.ProcessEnv;
}

const LABELS: Record<Provider, string> = {
  claude: "Claude   (Claude Code login, or ANTHROPIC_API_KEY)",
  openai: "OpenAI   (needs OPENAI_API_KEY)",
  gemini: "Gemini   (needs GEMINI_API_KEY)",
  compatible: "Local / OpenAI-compatible (Ollama, LM Studio, OpenRouter, ...)",
};

const MAX_SHOWN = 30;

export const defaultSetupDeps: SetupDeps = {
  async listModels(ai) {
    if (ai.provider === "gemini") return (await import("../harness/ai/gemini.js")).listGeminiModels(ai);
    if (ai.provider === "openai" || ai.provider === "compatible") return (await import("../harness/ai/openai.js")).listOpenAIModels(ai);
    return [];
  },
  async probe(ai) {
    const run = await runAgent({
      prompt: "This is a connection test. Answer with ok set to true.",
      output: z.object({ ok: z.boolean() }),
      read: [],
      ai,
      maxTurns: 3,
      maxBudgetUsd: 0.05,
      timeoutMs: 60_000,
    });
    return { costUsd: run.costUsd };
  },
  env: process.env,
};

async function choose(io: SetupIO, question: string, options: string[]): Promise<number> {
  options.forEach((o, i) => io.print(`  ${i + 1}) ${o}`));
  for (;;) {
    const n = Number((await io.ask(question)).trim());
    if (Number.isInteger(n) && n >= 1 && n <= options.length) return n - 1;
    io.print(`  enter a number from 1 to ${options.length}`);
  }
}

async function askNumber(io: SetupIO, question: string, fallback?: number): Promise<number> {
  for (;;) {
    const a = (await io.ask(question)).trim();
    if (!a && fallback !== undefined) return fallback;
    const n = Number(a);
    if (a && Number.isFinite(n) && n >= 0) return n;
    io.print("  enter a number (0 or more)");
  }
}

/** Lets the user pick from the provider's model list, narrowing it by typing part of a name. */
async function chooseModel(io: SetupIO, models: string[]): Promise<string> {
  let shown = models;
  for (;;) {
    shown.slice(0, MAX_SHOWN).forEach((m, i) => io.print(`  ${i + 1}) ${m}`));
    if (shown.length > MAX_SHOWN) io.print(`  ... ${shown.length - MAX_SHOWN} more: type part of a name to narrow the list`);
    const a = (await io.ask("Model (number, part of a name, or the full name): ")).trim();
    const n = Number(a);
    if (a && Number.isInteger(n) && n >= 1 && n <= Math.min(shown.length, MAX_SHOWN)) return shown[n - 1];
    if (models.includes(a)) return a;
    const narrowed = models.filter((m) => m.toLowerCase().includes(a.toLowerCase()));
    if (a && narrowed.length === 0) {
      const yes = (await io.ask(`"${a}" is not in the list. Use it anyway? [y/N] `)).trim().toLowerCase();
      if (yes === "y") return a;
    } else if (narrowed.length === 1) return narrowed[0];
    else if (a) shown = narrowed;
  }
}

export async function runSetup(io: SetupIO, deps: SetupDeps = defaultSetupDeps): Promise<AiSettings> {
  const current = loadAiSettings();
  if (current) io.print(`Current AI: ${describeAi(current)}`);
  io.print(`Which AI should ${APP} use?`);
  const provider = PROVIDERS[await choose(io, "> ", PROVIDERS.map((p) => LABELS[p]))];
  const ai: AiSettings = { provider };

  if (provider === "compatible") {
    ai.baseURL = (await io.ask("Endpoint URL [http://localhost:11434/v1 = Ollama]: ")).trim() || "http://localhost:11434/v1";
    const keyEnv = (await io.ask("Environment variable with its API key (Enter if none): ")).trim();
    if (keyEnv) ai.apiKeyEnv = keyEnv;
  }

  const keyEnv = apiKeyEnv(ai);
  const keyMissing = !!keyEnv && !deps.env[keyEnv];
  if (keyMissing) io.print(`${keyEnv} is not set. Set it in your shell (e.g. in ~/.zshrc: export ${keyEnv}=...), then run \`${APP} setup\` again to pick a model from the list.`);

  if (provider === "claude") {
    io.print(deps.env.ANTHROPIC_API_KEY ? "ANTHROPIC_API_KEY is set: calls are billed to that key." : "ANTHROPIC_API_KEY is not set: the Claude Code login is used, and usage counts against that plan.");
    const model = (await io.ask("Model (Enter for the default): ")).trim();
    if (model) ai.model = model;
  } else {
    let models: string[] = [];
    if (!keyMissing) {
      try {
        models = await deps.listModels(ai);
      } catch (e) {
        io.print(`Could not list models (${(e as Error).message.slice(0, 200)}).`);
      }
    }
    ai.model = models.length ? await chooseModel(io, models) : ((await io.ask("Model name: ")).trim() || undefined);

    // The cost caps need prices. They change, so they are asked, not built in.
    const local = provider === "compatible";
    io.print(`Token prices for ${ai.model ?? "this model"}, in USD per 1M tokens, from the provider's pricing page${local ? " (Enter for 0, e.g. a local model)" : ""}.`);
    ai.pricing = {
      inputPerMTok: await askNumber(io, "  input: ", local ? 0 : undefined),
      outputPerMTok: await askNumber(io, "  output (including reasoning): ", local ? 0 : undefined),
    };
  }

  saveAiSettings(ai);
  io.print(`Saved: ${describeAi(ai)} → ${aiSettingsFile()}`);
  const problems = aiProblems(ai, deps.env);
  if (problems.length) {
    for (const p of problems) io.print(`  still needed: ${p}`);
    return ai;
  }
  if ((await io.ask("Send a tiny test request now? It costs a fraction of a cent. [y/N] ")).trim().toLowerCase() === "y") {
    try {
      const r = await deps.probe(ai);
      io.print(`OK: the AI answered ($${r.costUsd.toFixed(4)}).`);
    } catch (e) {
      io.print(`The test failed: ${(e as Error).message.slice(0, 300)}`);
    }
  }
  return ai;
}
