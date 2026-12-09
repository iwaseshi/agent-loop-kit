import { APP } from "../infra/app.js";
import { aiProblems, loadAiSettings } from "./ai/settings.js";
import { AgentError, type AgentRun, type AgentTask } from "./ai/types.js";

// One agent call, whichever AI runs it. Loops call only this; the AI is chosen
// by the user (`<app> setup`, saved in ai.json) or by the task (task.ai).
//
// Every provider keeps the same harness:
// - walls: read-only access to task.read and nothing else (no writing, no
//   commands, no network), no settings picked up from the working folder;
// - exits: turns, budget and wall-clock limits;
// - contract: the answer must parse with the task's zod schema.
//
// The SDKs are loaded only when used, so an unused provider costs nothing.

export { AgentError, AiSettings, outputSchema, type AgentRun, type AgentTask } from "./ai/types.js";

export async function runAgent<T>(task: AgentTask<T>): Promise<AgentRun<T>> {
  const ai = task.ai ?? loadAiSettings();
  if (!ai) throw new AgentError(`no AI configured yet: run \`${APP} setup\``, 0);
  const problems = aiProblems(ai);
  if (problems.length) throw new AgentError(`AI settings are not ready: ${problems.join("; ")} (run \`${APP} setup\`)`, 0);

  switch (ai.provider) {
    case "claude": {
      const { runClaude } = await import("./ai/claude.js");
      return runClaude(task, ai);
    }
    case "openai":
    case "compatible": {
      const [{ openaiModel }, { runToolLoop }] = await Promise.all([import("./ai/openai.js"), import("./ai/loop.js")]);
      return runToolLoop(openaiModel(ai), task, ai.pricing!);
    }
    case "gemini": {
      const [{ geminiModel }, { runToolLoop }] = await Promise.all([import("./ai/gemini.js"), import("./ai/loop.js")]);
      return runToolLoop(geminiModel(ai), task, ai.pricing!);
    }
  }
}
