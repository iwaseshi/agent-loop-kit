import OpenAI from "openai";
import type { ChatCompletionMessageParam, ChatCompletionTool } from "openai/resources/chat/completions";
import type { AssistantMsg, ChatModel, Msg, ToolCall } from "./loop.js";
import { apiKeyEnv } from "./settings.js";
import type { ToolDef } from "./tools.js";
import type { AiSettings } from "./types.js";

// OpenAI, and any OpenAI-compatible endpoint (Ollama, LM Studio, OpenRouter,
// vLLM ...), through the official openai SDK's Chat Completions API. The SDK
// only talks; tools, walls and exits are the harness's (loop.ts).

const MAX_OUTPUT_TOKENS = 8_192;

export function toOpenAIMessages(system: string, messages: Msg[]): ChatCompletionMessageParam[] {
  const out: ChatCompletionMessageParam[] = [{ role: "system", content: system }];
  for (const m of messages) {
    if (m.role === "user") out.push({ role: "user", content: m.text });
    else if (m.role === "assistant")
      out.push({
        role: "assistant",
        content: m.text ?? null,
        ...(m.calls.length
          ? { tool_calls: m.calls.map((c) => ({ id: c.id, type: "function" as const, function: { name: c.name, arguments: c.argsError ? "{}" : JSON.stringify(c.args) } })) }
          : {}),
      });
    else for (const r of m.results) out.push({ role: "tool", tool_call_id: r.id, content: r.content });
  }
  return out;
}

export const toOpenAITools = (tools: ToolDef[]): ChatCompletionTool[] =>
  tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.parameters } }));

export function fromOpenAIMessage(m: { content?: string | null; tool_calls?: { id: string; type: string; function?: { name: string; arguments: string } }[] }): AssistantMsg {
  const calls: ToolCall[] = (m.tool_calls ?? [])
    .filter((c) => c.type === "function" && c.function)
    .map((c) => {
      try {
        const args = c.function!.arguments.trim() ? JSON.parse(c.function!.arguments) : {};
        return { id: c.id, name: c.function!.name, args: typeof args === "object" && args ? args : {} };
      } catch (e) {
        return { id: c.id, name: c.function!.name, args: {}, argsError: (e as Error).message };
      }
    });
  return { role: "assistant", text: m.content ?? undefined, calls };
}

export function openaiModel(ai: AiSettings): ChatModel {
  const keyEnv = apiKeyEnv(ai);
  const client = new OpenAI({
    apiKey: keyEnv ? process.env[keyEnv] : "not-needed", // local endpoints often need no key
    ...(ai.provider === "compatible" ? { baseURL: ai.baseURL } : {}),
    maxRetries: 2,
  });
  const model = ai.model!;
  return {
    provider: ai.provider,
    model,
    async step({ system, messages, tools, signal }) {
      const res = await client.chat.completions.create(
        { model, messages: toOpenAIMessages(system, messages), tools: toOpenAITools(tools), max_completion_tokens: MAX_OUTPUT_TOKENS },
        { signal },
      );
      const choice = res.choices[0];
      if (!choice) throw new Error("no choices in the response");
      return {
        message: fromOpenAIMessage(choice.message),
        usage: { inputTokens: res.usage?.prompt_tokens ?? 0, outputTokens: res.usage?.completion_tokens ?? 0 },
      };
    },
  };
}

/** Model names the endpoint offers (for setup). */
export async function listOpenAIModels(ai: AiSettings): Promise<string[]> {
  const keyEnv = apiKeyEnv(ai);
  const client = new OpenAI({ apiKey: keyEnv ? process.env[keyEnv] : "not-needed", ...(ai.provider === "compatible" ? { baseURL: ai.baseURL } : {}) });
  const ids: string[] = [];
  for await (const m of client.models.list()) ids.push(m.id);
  return ids.sort();
}
