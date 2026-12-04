import os from "node:os";
import path from "node:path";
import { query } from "@anthropic-ai/claude-agent-sdk";
import { AgentError, outputSchema, type AgentRun, type AgentTask, type AiSettings } from "./types.js";

// Claude through the Claude Agent SDK. The SDK runs the agent loop and has its
// own tools, so the harness only configures them:
// - walls: no settings files from the working folder (it could grant itself
//   permissions), read-only tools limited to task.read by path rule (a bare
//   "Read" would allow every file on the machine), anything else denied without asking;
// - exits: turns, budget (the SDK reports the real cost) and a timeout;
// - contract: structured output checked against the zod schema.
// Works with ANTHROPIC_API_KEY, or with the Claude Code login when it is not set.

export async function runClaude<T>(task: AgentTask<T>, ai: AiSettings): Promise<AgentRun<T>> {
  const dirs = task.read.map((d) => path.resolve(d));
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), task.timeoutMs);
  try {
    for await (const msg of query({
      prompt: task.prompt,
      options: {
        cwd: dirs[0] ?? os.tmpdir(),
        ...(dirs.length > 1 ? { additionalDirectories: dirs.slice(1) } : {}),
        model: ai.model,
        ...(task.system ? { systemPrompt: task.system } : {}),
        tools: dirs.length ? ["Read", "Grep", "Glob"] : [],
        allowedTools: dirs.map((d) => `Read(/${d}/**)`), // "//" = absolute path in permission rules
        settingSources: [],
        permissionMode: "dontAsk",
        maxTurns: task.maxTurns,
        maxBudgetUsd: task.maxBudgetUsd,
        abortController: abort,
        outputFormat: { type: "json_schema", schema: outputSchema(task.output) },
      },
    })) {
      if (msg.type !== "result") continue;
      if (msg.subtype !== "success" || msg.is_error) {
        const why = msg.subtype === "success" ? msg.result : `${msg.subtype}: ${msg.errors.join("; ")}`;
        throw new AgentError(why, msg.total_cost_usd);
      }
      const parsed = task.output.safeParse(msg.structured_output);
      if (!parsed.success) throw new AgentError(`invalid structured output: ${parsed.error.message}`, msg.total_cost_usd);
      return {
        output: parsed.data,
        costUsd: msg.total_cost_usd,
        turns: msg.num_turns,
        denials: msg.permission_denials.map((d) => ({ tool: d.tool_name, input: JSON.stringify(d.tool_input).slice(0, 200) })),
        provider: "claude",
        model: ai.model ?? "default",
      };
    }
    throw new AgentError("agent ended without a result", 0);
  } catch (e) {
    if (abort.signal.aborted && !(e instanceof AgentError)) throw new AgentError(`timed out after ${task.timeoutMs} ms`, 0);
    throw e;
  } finally {
    clearTimeout(timer);
  }
}
