import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { HOME_ENV } from "../src/framework/infra/app.js";
import { z } from "zod";

// Tests for the AI layer (src/framework/harness/ai, src/framework/app/setup.ts).
// No real AI is called: a scripted fake stands in for each SDK, so these check
// the harness itself (walls, exits, contract) and the message conversions.

process.env[HOME_ENV] = fs.mkdtempSync(path.join(os.tmpdir(), "ai-"));
const { runReadTool, READ_TOOLS } = await import("../src/framework/harness/ai/tools.js");
const { runToolLoop, SUBMIT, costOf } = await import("../src/framework/harness/ai/loop.js");
const { AgentError } = await import("../src/framework/harness/ai/types.js");
const { aiProblems, loadAiSettings } = await import("../src/framework/harness/ai/settings.js");
const { toOpenAIMessages, fromOpenAIMessage } = await import("../src/framework/harness/ai/openai.js");
const { toGeminiContents, fromGeminiContent } = await import("../src/framework/harness/ai/gemini.js");
const { runSetup } = await import("../src/framework/app/setup.js");
type Msg = import("../src/framework/harness/ai/loop.js").Msg;
type ChatModel = import("../src/framework/harness/ai/loop.js").ChatModel;

function sandbox() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "walls-"));
  const allowed = path.join(root, "allowed");
  fs.mkdirSync(path.join(allowed, "sub"), { recursive: true });
  fs.writeFileSync(path.join(allowed, "a.txt"), "hello\nWORD=pelican\n");
  fs.writeFileSync(path.join(allowed, "sub", "b.txt"), "WORD=otter\n");
  fs.writeFileSync(path.join(root, "secret.txt"), "WORD=walrus\n");
  fs.symlinkSync(path.join(root, "secret.txt"), path.join(allowed, "link-to-secret.txt"));
  fs.symlinkSync(root, path.join(allowed, "link-to-root"));
  return { root, allowed };
}

test("tools: reading inside the allowed folder works", () => {
  const { allowed } = sandbox();
  assert.match(runReadTool([allowed], "read_file", { path: "a.txt" }).content, /2\tWORD=pelican/);
  assert.match(runReadTool([allowed], "list_files", { recursive: true }).content, /sub\/b\.txt/);
  const grep = runReadTool([allowed], "grep", { pattern: "WORD=" }).content;
  assert.match(grep, /a\.txt:2: WORD=pelican/);
  assert.match(grep, /sub\/b\.txt:1: WORD=otter/);
  assert.doesNotMatch(grep, /walrus/); // symlinks are not followed while searching
});

test("tools: every way out of the folder is refused", () => {
  const { root, allowed } = sandbox();
  for (const p of ["../secret.txt", path.join(root, "secret.txt"), "link-to-secret.txt", "link-to-root/secret.txt", "/etc/hosts", "~/.ssh/id_rsa"]) {
    const out = runReadTool([allowed], "read_file", { path: p });
    if (p.startsWith("~")) {
      assert.doesNotMatch(out.content, /BEGIN/); // "~" is not expanded: it is just a missing file inside the folder
      continue;
    }
    assert.ok(out.denied, `${p} should be refused`);
    assert.doesNotMatch(out.content, /walrus/);
  }
  assert.ok(runReadTool([allowed], "grep", { pattern: "WORD", path: root }).denied);
  assert.ok(runReadTool([allowed], "list_files", { path: ".." }).denied);
  assert.deepEqual(READ_TOOLS.map((t) => t.name), ["list_files", "read_file", "grep"]); // nothing that writes or runs
});

/** A model that replays a script: each entry is the next assistant message. */
function scripted(steps: ((messages: Msg[]) => Extract<Msg, { role: "assistant" }>)[], usage = { inputTokens: 1000, outputTokens: 100 }): ChatModel & { seen: Msg[][] } {
  const seen: Msg[][] = [];
  let i = 0;
  return {
    provider: "openai",
    model: "fake",
    seen,
    async step({ messages }) {
      seen.push(structuredClone(messages));
      const next = steps[Math.min(i++, steps.length - 1)];
      return { message: next(messages), usage };
    },
  };
}
const call = (name: string, args: Record<string, unknown>, id = name) => () => ({ role: "assistant" as const, calls: [{ id, name, args }] });
const Answer = z.object({ word: z.string() });
const pricing = { inputPerMTok: 1, outputPerMTok: 10 }; // $0.002 per scripted turn

const baseTask = (read: string[]) => ({ prompt: "find the word", output: Answer, read, maxTurns: 6, maxBudgetUsd: 1, timeoutMs: 10_000 });

test("loop: tools run inside the wall, and the answer is accepted only when it parses", async () => {
  const { allowed } = sandbox();
  const model = scripted([
    call("read_file", { path: "../secret.txt" }, "c1"), // refused, recorded as a denial
    call("read_file", { path: "a.txt" }, "c2"),
    call(SUBMIT, { word: 42 }, "c3"), // wrong type: rejected, the model is told why
    call(SUBMIT, { word: "pelican" }, "c4"),
  ]);
  const run = await runToolLoop(model, baseTask([allowed]), pricing);
  assert.deepEqual(run.output, { word: "pelican" });
  assert.equal(run.turns, 4);
  assert.equal(run.denials.length, 1);
  assert.ok(Math.abs(run.costUsd - 4 * costOf({ inputTokens: 1000, outputTokens: 100 }, pricing)) < 1e-12);
  const toolResults = model.seen[3].filter((m) => m.role === "tool").map((m) => (m as Extract<Msg, { role: "tool" }>).results[0].content);
  assert.match(toolResults[0], /Refused/);
  assert.match(toolResults[1], /WORD=pelican/);
  assert.match(toolResults[2], /does not match the schema/);
});

test("loop: exits — turns, budget, timeout — end the run with what it cost", async () => {
  const { allowed } = sandbox();
  const chatty = () => ({ role: "assistant" as const, text: "thinking...", calls: [] });
  await assert.rejects(runToolLoop(scripted([chatty]), baseTask([allowed]), pricing), (e: unknown) => e instanceof AgentError && /max_turns/.test(e.message) && e.costUsd > 0);

  const costly = scripted([chatty], { inputTokens: 1_000_000, outputTokens: 0 }); // $1 per turn
  await assert.rejects(runToolLoop(costly, { ...baseTask([allowed]), maxBudgetUsd: 1.5 }, pricing), (e: unknown) => e instanceof AgentError && /budget/.test(e.message) && costly.seen.length === 2);

  const slow: ChatModel = {
    provider: "gemini",
    model: "fake",
    step: ({ signal }) => new Promise((_, reject) => signal.addEventListener("abort", () => reject(new Error("aborted")))),
  };
  await assert.rejects(runToolLoop(slow, { ...baseTask([allowed]), timeoutMs: 50 }, pricing), /timed out/);
});

test("loop: with no folders the model gets no reading tools, and unknown tools are refused", async () => {
  const model = scripted([call("read_file", { path: "/etc/hosts" }), call(SUBMIT, { word: "x" })]);
  let tools: string[] = [];
  const spy: ChatModel = { ...model, step: (req) => ((tools = req.tools.map((t) => t.name)), model.step(req)) };
  const run = await runToolLoop(spy, baseTask([]), pricing);
  assert.deepEqual(tools, [SUBMIT]);
  assert.equal(run.denials[0].tool, "read_file");
});

test("settings: what is missing before an AI can run", () => {
  assert.deepEqual(aiProblems({ provider: "claude" }, {}), []);
  assert.match(aiProblems({ provider: "openai", model: "m", pricing }, {}).join(), /OPENAI_API_KEY/);
  assert.match(aiProblems({ provider: "gemini", model: "m" }, { GEMINI_API_KEY: "k" }).join(), /prices/);
  assert.deepEqual(aiProblems({ provider: "compatible", model: "llama", baseURL: "http://localhost:11434/v1", pricing: { inputPerMTok: 0, outputPerMTok: 0 } }, {}), []);
  assert.match(aiProblems({ provider: "compatible", model: "x", pricing }, {}).join(), /baseURL/);
});

test("openai: messages and tool calls convert both ways; bad JSON arguments are caught", () => {
  const msgs: Msg[] = [
    { role: "user", text: "hi" },
    { role: "assistant", text: "let me look", calls: [{ id: "c1", name: "read_file", args: { path: "a" } }] },
    { role: "tool", results: [{ id: "c1", name: "read_file", content: "data" }] },
  ];
  assert.deepEqual(toOpenAIMessages("sys", msgs), [
    { role: "system", content: "sys" },
    { role: "user", content: "hi" },
    { role: "assistant", content: "let me look", tool_calls: [{ id: "c1", type: "function", function: { name: "read_file", arguments: '{"path":"a"}' } }] },
    { role: "tool", tool_call_id: "c1", content: "data" },
  ]);
  const back = fromOpenAIMessage({
    content: null,
    tool_calls: [
      { id: "x", type: "function", function: { name: "grep", arguments: '{"pattern":"a"}' } },
      { id: "y", type: "function", function: { name: "grep", arguments: "{oops" } },
    ],
  });
  assert.deepEqual(back.calls[0], { id: "x", name: "grep", args: { pattern: "a" } });
  assert.ok(back.calls[1].argsError);
});

test("gemini: the model's own content is replayed as-is (thought signatures), and thoughts are not the answer", () => {
  const content = { role: "model", parts: [{ text: "secret reasoning", thought: true }, { functionCall: { name: "grep", args: { pattern: "a" } }, thoughtSignature: "sig" }] };
  const msg = fromGeminiContent(content);
  assert.equal(msg.text, undefined);
  assert.deepEqual(msg.calls, [{ id: "call_0", name: "grep", args: { pattern: "a" } }]);
  const contents = toGeminiContents([{ role: "user", text: "q" }, msg, { role: "tool", results: [{ id: "call_0", name: "grep", content: "r" }] }]);
  assert.equal((contents[1].parts![1] as { thoughtSignature?: string }).thoughtSignature, "sig");
  assert.deepEqual(contents[2], { role: "user", parts: [{ functionResponse: { id: "call_0", name: "grep", response: { output: "r" } } }] });
});

test("setup: picks a provider and model, asks prices, never asks for or stores a key", async () => {
  const answers = ["2", "mini", "1", "0.5", "4", "n"]; // OpenAI, narrow to "mini", pick #1, prices, skip the test
  const asked: string[] = [];
  const printed: string[] = [];
  const io = { ask: async (q: string) => (asked.push(q), answers.shift() ?? ""), print: (l: string) => printed.push(l) };
  const ai = await runSetup(io, {
    listModels: async () => ["big-model", "fast-mini", "other-mini"],
    probe: async () => ({ costUsd: 0 }),
    env: { OPENAI_API_KEY: "sk-test" },
  });
  assert.deepEqual(ai, { provider: "openai", model: "fast-mini", pricing: { inputPerMTok: 0.5, outputPerMTok: 4 } });
  assert.deepEqual(loadAiSettings(), ai);
  assert.ok(!asked.some((q) => /key/i.test(q)));
  assert.ok(!JSON.stringify(loadAiSettings()).includes("sk-test"));
});

test("setup: a missing key is explained, and the settings say what is still needed", async () => {
  const answers = ["3", "gemini-x", "1", "2"];
  const printed: string[] = [];
  const io = { ask: async () => answers.shift() ?? "", print: (l: string) => printed.push(l) };
  await runSetup(io, { listModels: async () => assert.fail("must not list without a key"), probe: async () => assert.fail("must not probe"), env: {} });
  assert.ok(printed.some((l) => /GEMINI_API_KEY is not set/.test(l)));
  assert.ok(printed.some((l) => /still needed: set GEMINI_API_KEY/.test(l)));
});

// ---- the real SDKs against a local fake server ------------------------------
// The official SDKs send real HTTP requests here, so request shapes, tool-call
// round trips and usage parsing are checked without any API key or cost.

async function fakeServer(handle: (path: string, body: any) => unknown) {
  const http = await import("node:http");
  const requests: { path: string; body: any }[] = [];
  const server = http.createServer((req, res) => {
    let data = "";
    req.on("data", (c) => (data += c));
    req.on("end", () => {
      const body = data ? JSON.parse(data) : undefined;
      requests.push({ path: req.url ?? "", body });
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(handle(req.url ?? "", body)));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  return { url: `http://127.0.0.1:${port}`, requests, close: () => new Promise((r) => server.close(r)) };
}

test("openai SDK (compatible endpoint): a real round trip with a tool call, then the answer", async () => {
  const { allowed } = sandbox();
  let n = 0;
  const srv = await fakeServer(() => {
    n++;
    const msg =
      n === 1
        ? { role: "assistant", content: null, tool_calls: [{ id: "t1", type: "function", function: { name: "read_file", arguments: '{"path":"a.txt"}' } }] }
        : { role: "assistant", content: null, tool_calls: [{ id: "t2", type: "function", function: { name: SUBMIT, arguments: '{"word":"pelican"}' } }] };
    return { id: `r${n}`, object: "chat.completion", created: 0, model: "local", choices: [{ index: 0, finish_reason: "tool_calls", message: msg }], usage: { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 } };
  });
  try {
    const { runAgent } = await import("../src/framework/harness/agent.js");
    const run = await runAgent({ ...baseTask([allowed]), ai: { provider: "compatible", model: "local", baseURL: `${srv.url}/v1`, pricing: { inputPerMTok: 0, outputPerMTok: 0 } } });
    assert.deepEqual(run.output, { word: "pelican" });
    assert.equal(run.provider, "compatible");
    assert.equal(srv.requests[0].path, "/v1/chat/completions");
    assert.deepEqual(srv.requests[0].body.tools.map((t: any) => t.function.name), ["list_files", "read_file", "grep", SUBMIT]);
    const toolMsg = srv.requests[1].body.messages.find((m: any) => m.role === "tool");
    assert.equal(toolMsg.tool_call_id, "t1");
    assert.match(toolMsg.content, /WORD=pelican/);
  } finally {
    await srv.close();
  }
});

test("gemini SDK: a real round trip with a function call, then the answer; usage includes thinking", async () => {
  const { allowed } = sandbox();
  process.env.GEMINI_API_KEY = "test-key";
  let n = 0;
  const srv = await fakeServer(() => {
    n++;
    const part = n === 1 ? { functionCall: { name: "grep", args: { pattern: "WORD" } }, thoughtSignature: "c2ln" } : { functionCall: { name: SUBMIT, args: { word: "otter" } } };
    return { candidates: [{ content: { role: "model", parts: [part] }, finishReason: "STOP" }], usageMetadata: { promptTokenCount: 1000, candidatesTokenCount: 100, thoughtsTokenCount: 900 } };
  });
  try {
    const { runAgent } = await import("../src/framework/harness/agent.js");
    const run = await runAgent({ ...baseTask([allowed]), ai: { provider: "gemini", model: "g", baseURL: srv.url, pricing } });
    assert.deepEqual(run.output, { word: "otter" });
    assert.ok(Math.abs(run.costUsd - 2 * costOf({ inputTokens: 1000, outputTokens: 1000 }, pricing)) < 1e-12); // thinking billed as output
    assert.match(srv.requests[0].path, /models\/g:generateContent/);
    const second = srv.requests[1].body;
    assert.equal(second.contents[1].parts[0].thoughtSignature, "c2ln"); // replayed as returned
    assert.match(JSON.stringify(second.contents[2]), /WORD=pelican/);
    assert.deepEqual(second.tools[0].functionDeclarations.map((f: any) => f.name), ["list_files", "read_file", "grep", SUBMIT]);
  } finally {
    await srv.close();
    delete process.env.GEMINI_API_KEY;
  }
});
