import path from "node:path";
import { homeRoots } from "../../infra/home.js";
import { readJson, writeJsonAtomic } from "../store.js";
import { AiSettings, type Provider } from "./types.js";

// Which AI the app uses, chosen once (agent-loop-kit setup) and shared by every
// loop. A loop may override it for its own calls (AgentTask.ai).
//
// API keys are never stored: each provider reads its key from the environment.

export const aiSettingsFile = () => path.join(homeRoots().config, "ai.json");

export function loadAiSettings(): AiSettings | null {
  const raw = readJson<unknown>(aiSettingsFile(), null);
  return raw === null ? null : AiSettings.parse(raw);
}

export function saveAiSettings(s: AiSettings): void {
  writeJsonAtomic(aiSettingsFile(), AiSettings.parse(s));
}

/** The environment variable a provider reads its key from (undefined = no key needed). */
export function apiKeyEnv(s: Pick<AiSettings, "provider" | "apiKeyEnv">): string | undefined {
  const byProvider: Record<Provider, string | undefined> = {
    claude: undefined, // ANTHROPIC_API_KEY if set, otherwise the Claude Code login
    openai: "OPENAI_API_KEY",
    gemini: "GEMINI_API_KEY",
    compatible: s.apiKeyEnv,
  };
  return byProvider[s.provider];
}

/** Why these settings cannot run yet (empty = ready). Checked before every call. */
export function aiProblems(s: AiSettings, env: NodeJS.ProcessEnv = process.env): string[] {
  const problems: string[] = [];
  const keyEnv = apiKeyEnv(s);
  if (keyEnv && !env[keyEnv]) problems.push(`set ${keyEnv} in your environment (the API key for ${s.provider})`);
  if (s.provider !== "claude") {
    if (!s.model) problems.push(`choose a model for ${s.provider}`);
    // Without prices the cost caps cannot work, so a paid model would run unbounded.
    if (!s.pricing) problems.push(`set token prices for ${s.model ?? s.provider} (needed for the cost caps; use 0 for a free local model)`);
  }
  if (s.provider === "compatible" && !s.baseURL) problems.push("set the endpoint URL (baseURL) for the compatible provider");
  return problems;
}

export function describeAi(s: AiSettings): string {
  return [s.provider, s.model ?? "(default model)", s.baseURL].filter(Boolean).join(" · ");
}
