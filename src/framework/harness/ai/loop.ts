import { READ_TOOLS, runReadTool, type ToolDef } from "./tools.js";
import { AgentError, outputSchema, type AgentRun, type AgentTask, type Pricing, type Provider } from "./types.js";

// The agent loop the harness runs itself, for SDKs that only talk (OpenAI,
// Gemini, compatible endpoints). The model asks for tools; the harness decides
// whether to run them (walls), counts turns, tokens and time (exits), and
// accepts an answer only through submit_result when it parses (contract).

export interface ToolCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
  /** Set when the model's arguments were not valid JSON. */
  argsError?: string;
}

export type Msg =
  | { role: "user"; text: string }
  /** `raw` keeps the provider's own message so it can be replayed exactly (e.g. Gemini thought signatures). */
  | { role: "assistant"; text?: string; calls: ToolCall[]; raw?: unknown }
  | { role: "tool"; results: { id: string; name: string; content: string }[] };

export type AssistantMsg = Extract<Msg, { role: "assistant" }>;

export interface StepRequest {
  system: string;
  messages: Msg[];
  tools: ToolDef[];
  signal: AbortSignal;
}

/** One SDK, reduced to a single turn: send the conversation, get the model's next message and its token usage. */
export interface ChatModel {
  provider: Provider;
  model: string;
  step(req: StepRequest): Promise<{ message: AssistantMsg; usage: { inputTokens: number; outputTokens: number } }>;
}

export const SUBMIT = "submit_result";

const LOOP_RULES = `Rules:
- When you are done, call ${SUBMIT} exactly once with your final answer. Plain text is not an answer.
- Only the tools listed exist. You can only read; you cannot write files, run commands or use the network.`;

export function costOf(usage: { inputTokens: number; outputTokens: number }, p: Pricing): number {
  return (usage.inputTokens * p.inputPerMTok + usage.outputTokens * p.outputPerMTok) / 1_000_000;
}

export async function runToolLoop<T>(model: ChatModel, task: AgentTask<T>, pricing: Pricing): Promise<AgentRun<T>> {
  const schema = outputSchema(task.output);
  if (schema.type !== "object") throw new Error("AgentTask.output must be a zod object");
  const tools: ToolDef[] = [
    ...(task.read.length ? READ_TOOLS : []),
    { name: SUBMIT, description: "Submit your final answer. Call once, when you are done.", parameters: schema },
  ];
  const system = [task.system, task.read.length ? `Working folder: ${task.read[0]}${task.read.length > 1 ? `\nAlso readable: ${task.read.slice(1).join(", ")}` : ""}` : "", LOOP_RULES]
    .filter(Boolean)
    .join("\n\n");
  const messages: Msg[] = [{ role: "user", text: task.prompt }];
  const denials: AgentRun<T>["denials"] = [];
  let costUsd = 0;

  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), task.timeoutMs);
  try {
    for (let turn = 1; turn <= task.maxTurns; turn++) {
      let step: Awaited<ReturnType<ChatModel["step"]>>;
      try {
        step = await model.step({ system, messages, tools, signal: abort.signal });
      } catch (e) {
        if (abort.signal.aborted) throw new AgentError(`timed out after ${task.timeoutMs} ms`, costUsd);
        throw new AgentError(`${model.provider} request failed: ${(e as Error).message}`, costUsd);
      }
      costUsd += costOf(step.usage, pricing);
      // Checked after every turn: one turn can overshoot, the next one never starts.
      if (costUsd > task.maxBudgetUsd) throw new AgentError(`error_max_budget_usd: spent $${costUsd.toFixed(4)} of $${task.maxBudgetUsd}`, costUsd);
      messages.push(step.message);

      if (!step.message.calls.length) {
        messages.push({ role: "user", text: `Call ${SUBMIT} with your final answer.` });
        continue;
      }
      const results: Extract<Msg, { role: "tool" }>["results"] = [];
      for (const call of step.message.calls) {
        if (call.argsError) {
          results.push({ id: call.id, name: call.name, content: `Your arguments were not valid JSON (${call.argsError}). Call again.` });
        } else if (call.name === SUBMIT) {
          const parsed = task.output.safeParse(call.args);
          if (parsed.success) return { output: parsed.data, costUsd, turns: turn, denials, provider: model.provider, model: model.model };
          results.push({ id: call.id, name: call.name, content: `Rejected: the answer does not match the schema.\n${parsed.error.message}\nFix it and call ${SUBMIT} again.` });
        } else if (task.read.length && READ_TOOLS.some((t) => t.name === call.name)) {
          const out = runReadTool(task.read, call.name, call.args);
          if (out.denied) denials.push({ tool: call.name, input: JSON.stringify(call.args).slice(0, 200) });
          results.push({ id: call.id, name: call.name, content: out.content });
        } else {
          denials.push({ tool: call.name, input: JSON.stringify(call.args).slice(0, 200) });
          results.push({ id: call.id, name: call.name, content: `Refused: there is no tool named ${call.name}.` });
        }
      }
      messages.push({ role: "tool", results });
    }
    throw new AgentError(`error_max_turns: no valid answer within ${task.maxTurns} turns`, costUsd);
  } finally {
    clearTimeout(timer);
  }
}
