import { GoogleGenAI, type Content, type Part } from "@google/genai";
import type { AssistantMsg, ChatModel, Msg, ToolCall } from "./loop.js";
import type { ToolDef } from "./tools.js";
import type { AiSettings } from "./types.js";

// Gemini through the official @google/genai SDK. The SDK only talks; tools,
// walls and exits are the harness's (loop.ts). Automatic function calling is
// switched off so the SDK never runs anything on its own.

const MAX_OUTPUT_TOKENS = 8_192;

export function toGeminiContents(messages: Msg[]): Content[] {
  return messages.map((m): Content => {
    if (m.role === "user") return { role: "user", parts: [{ text: m.text }] };
    if (m.role === "assistant") {
      // Replay the model's own content as returned: it carries thought signatures the API expects back.
      if (m.raw) return m.raw as Content;
      const parts: Part[] = [...(m.text ? [{ text: m.text }] : []), ...m.calls.map((c) => ({ functionCall: { id: c.id, name: c.name, args: c.args } }))];
      return { role: "model", parts };
    }
    return { role: "user", parts: m.results.map((r) => ({ functionResponse: { id: r.id, name: r.name, response: { output: r.content } } })) };
  });
}

export function fromGeminiContent(content: Content | undefined): AssistantMsg {
  const parts = content?.parts ?? [];
  const calls: ToolCall[] = parts
    .filter((p) => p.functionCall?.name)
    .map((p, i) => ({ id: p.functionCall!.id ?? `call_${i}`, name: p.functionCall!.name!, args: p.functionCall!.args ?? {} }));
  const text = parts
    .filter((p) => typeof p.text === "string" && !p.thought)
    .map((p) => p.text)
    .join("");
  return { role: "assistant", text: text || undefined, calls, raw: content ? { role: "model", parts } : undefined };
}

const client = (ai?: AiSettings) => new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY, ...(ai?.baseURL ? { httpOptions: { baseUrl: ai.baseURL } } : {}) });

export function geminiModel(ai: AiSettings): ChatModel {
  const gemini = client(ai);
  const model = ai.model!;
  return {
    provider: "gemini",
    model,
    async step({ system, messages, tools, signal }: { system: string; messages: Msg[]; tools: ToolDef[]; signal: AbortSignal }) {
      const res = await gemini.models.generateContent({
        model,
        contents: toGeminiContents(messages),
        config: {
          systemInstruction: system,
          tools: [{ functionDeclarations: tools.map((t) => ({ name: t.name, description: t.description, parametersJsonSchema: t.parameters })) }],
          automaticFunctionCalling: { disable: true },
          maxOutputTokens: MAX_OUTPUT_TOKENS,
          abortSignal: signal,
        },
      });
      const u = res.usageMetadata;
      return {
        message: fromGeminiContent(res.candidates?.[0]?.content),
        usage: {
          inputTokens: (u?.promptTokenCount ?? 0) + (u?.toolUsePromptTokenCount ?? 0),
          outputTokens: (u?.candidatesTokenCount ?? 0) + (u?.thoughtsTokenCount ?? 0), // thinking is billed as output
        },
      };
    },
  };
}

/** Model names that can generate content (for setup). */
export async function listGeminiModels(ai?: AiSettings): Promise<string[]> {
  const names: string[] = [];
  for await (const m of await client(ai).models.list()) {
    if (m.name && (m.supportedActions ?? []).includes("generateContent")) names.push(m.name.replace(/^models\//, ""));
  }
  return names.sort();
}
