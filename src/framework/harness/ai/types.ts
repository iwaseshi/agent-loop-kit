import { z } from "zod";

// The provider-neutral contract between a loop and whichever AI runs it.

export interface AgentTask<T> {
  prompt: string;
  /** Standing instructions for this kind of call. */
  system?: string;
  /** The contract: the answer must parse with this schema (a zod object). */
  output: z.ZodType<T>;
  /**
   * Wall: folders the agent may read, read-only. The first one is the working
   * folder. Empty = the agent gets no tools at all and answers from the prompt.
   */
  read: string[];
  /** Exits. */
  maxTurns: number;
  maxBudgetUsd: number;
  timeoutMs: number;
  /** Use this AI instead of the configured one (e.g. a loop's own choice). */
  ai?: AiSettings;
}

export interface AgentRun<T> {
  output: T;
  costUsd: number;
  turns: number;
  /** Tool calls the walls refused: a sign the agent wanted something the harness does not allow. */
  denials: { tool: string; input: string }[];
  provider: Provider;
  model: string;
}

/** An agent call that did not produce a valid result. Carries what it cost anyway. */
export class AgentError extends Error {
  constructor(
    message: string,
    public costUsd: number,
  ) {
    super(message);
  }
}

export const PROVIDERS = ["claude", "openai", "gemini", "compatible"] as const;
export type Provider = (typeof PROVIDERS)[number];

export const Pricing = z.object({
  /** USD per 1M input tokens. */
  inputPerMTok: z.number().min(0),
  /** USD per 1M output tokens (including reasoning tokens). */
  outputPerMTok: z.number().min(0),
});
export type Pricing = z.infer<typeof Pricing>;

export const AiSettings = z.object({
  provider: z.enum(PROVIDERS),
  /** Model name as the provider spells it. Optional for claude (the SDK's default). */
  model: z.string().optional(),
  /** compatible: the OpenAI-compatible endpoint, e.g. http://localhost:11434/v1. gemini: optional proxy / alternative endpoint. */
  baseURL: z.string().optional(),
  /** compatible only: the environment variable holding the API key, if the endpoint needs one. */
  apiKeyEnv: z.string().optional(),
  /** Token prices, for the cost caps. Not used for claude (the SDK reports the cost). */
  pricing: Pricing.optional(),
});
export type AiSettings = z.infer<typeof AiSettings>;

/**
 * JSON Schema for the model. Draft-7 without $schema: the Claude Code CLI's
 * validator rejects zod's default 2020-12 meta-schema, and the others accept draft-7.
 */
export function outputSchema(schema: z.ZodType): Record<string, unknown> {
  const { $schema: _drop, ...rest } = z.toJSONSchema(schema, { target: "draft-7" }) as Record<string, unknown>;
  return rest;
}
