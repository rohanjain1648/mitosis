const test = require("node:test");
const assert = require("node:assert/strict");
const { resolveProvider } = require("../src/architect/provider");
const { sanitizeToolName, mcpToolsToFunctions, normaliseStrict, toolSchemas, HOLD_TOOL, AUTOPILOT_TOOLS, ASK_TOOLS } = require("../src/architect/tools");
const { Budget } = require("../src/architect/budget");
const { Architect } = require("../src/architect/loop");
const { SYSTEM_PROMPT, buildEpisodeMessage } = require("../src/architect/prompt");

const MODULES = ["fraud", "pricing", "recommend"];
const MCP_TOOLS = ["getSnapshot", "describeSystem", "getDecisionLog", "splitModule", "mergeModule", "scaleModule", "scaleWorkers", "applyPlan", "setLoad", "runScenario", "setAutopilot", "pinModule", "unpinModule", "acceptAdvice", "injectFault", "askArchitect", "resetDemo"]
  .map((n) => ({ name: `Mitosis.${n}`, description: `gg: ${n}`, inputSchema: { type: "object", properties: {} } }));

// A fake adapter: replays scripted step results (or throws scripted errors) and records every request.
function fakeAdapter(script) {
  const requests = [];
  let i = 0;
  return {
    requests,
    userTurn: (text) => ({ role: "user", content: text }),
    toolResult: (call, text) => ({ role: "tool", tool_call_id: call.id, content: text }),
    async step(req) {
      requests.push({ ...req, turns: req.turns.slice() });
      const next = typeof script === "function" ? script(i++) : script[Math.min(i++, script.length - 1)];
      if (next instanceof Error) throw next;
      return { append: [], text: "", usage: { input: 100, output: 20 }, headers: {}, ...next };
    },
  };
}
const call = (name, args, id = "c1") => ({ id, name, args, rawArgs: JSON.stringify(args) });

function fakeCommands() {
  const calls = [];
  const records = [];
  const ok = (kind) => async (...a) => { calls.push([kind, ...a]); return { ok: true, message: `${kind} done` }; };
  return {
    calls, records,
    pins: new Set(), lastMigratedAt: {},
    split: ok("split"), merge: ok("merge"), scale: ok("scale"), scaleWorkers: ok("scaleWorkers"),
    pin: ok("pin"), unpin: ok("unpin"), acceptAdvice: ok("acceptAdvice"),
    log: { add: (r) => { records.push(r); return `d${records.length}`; }, list: () => [] },
  };
}

function makeArchitect({ script, commands = fakeCommands(), budget = new Budget({ minIntervalMs: 0 }), log = () => {}, nowMs = 1_000_000, provider = { provider: "groq", model: "m", apiKey: "gsk-xyz" }, state = {} } = {}) {
  const adapter = fakeAdapter(script);
  const getState = () => ({ description: "SYSTEM DESCRIPTION: fraud embedded", pins: [...commands.pins], cooldowns: {}, inFlight: false, sloP99Ms: 150, ...state });
  const arch = new Architect({ adapter, commands, getState, budget, log, now: () => nowMs, provider, mcpTools: async () => MCP_TOOLS, modules: MODULES });
  return { arch, adapter, commands, budget };
}

test("resolveProvider: none → null; Groq only; OpenAI only; both → Groq; LLM_PROVIDER=openai wins", () => {
  assert.equal(resolveProvider({}), null);
  const g = resolveProvider({ GROQ_API_KEY: "gsk-1" });
  assert.deepEqual([g.provider, g.model, g.api, g.baseURL, g.apiKey], ["groq", "openai/gpt-oss-120b", "chat", "https://api.groq.com/openai/v1", "gsk-1"]);
  const o = resolveProvider({ OPENAI_API_KEY: "sk-1" });
  assert.deepEqual([o.provider, o.model, o.api, o.baseURL], ["openai", "gpt-6.2-sol", "responses", undefined]);
  assert.equal(resolveProvider({ GROQ_API_KEY: "gsk-1", OPENAI_API_KEY: "sk-1" }).provider, "groq");
  const forced = resolveProvider({ GROQ_API_KEY: "gsk-1", OPENAI_API_KEY: "sk-1", LLM_PROVIDER: "openai", LLM_MODEL: "x" });
  assert.deepEqual([forced.provider, forced.apiKey, forced.model], ["openai", "sk-1", "x"]);
  assert.equal(resolveProvider({ GROQ_API_KEY: "  " }), null, "blank keys do not count");
});

test("sanitizeToolName maps Mitosis.splitModule to Mitosis_splitModule and nameMap maps it back", () => {
  assert.equal(sanitizeToolName("Mitosis.splitModule"), "Mitosis_splitModule");
  assert.equal(sanitizeToolName("a b/c".repeat(30)).length, 64);
  const { defs, nameMap } = mcpToolsToFunctions(MCP_TOOLS, { allow: AUTOPILOT_TOOLS, strict: false, schemas: toolSchemas(MODULES) });
  assert.deepEqual(defs.map((d) => d.name).sort(), ["Mitosis_mergeModule", "Mitosis_scaleModule", "Mitosis_scaleWorkers", "Mitosis_splitModule"]);
  assert.equal(nameMap.get("Mitosis_splitModule"), "Mitosis.splitModule");
  const split = defs.find((d) => d.name === "Mitosis_splitModule");
  assert.equal(split.description, "gg: splitModule", "descriptions come from MCP");
  assert.deepEqual(split.parameters.properties.module.enum, MODULES, "parameters come from the local typed schemas");
  assert.ok(!ASK_TOOLS.includes("setLoad") && !ASK_TOOLS.includes("injectFault") && ASK_TOOLS.includes("describeSystem"));
  assert.equal(HOLD_TOOL.name, "hold");
});

test("strict normalisation: additionalProperties false and every property required", () => {
  const s = normaliseStrict({ type: "object", properties: { a: { type: "string" }, b: { type: "object", properties: { c: { type: "integer" } } } }, required: ["a"] });
  assert.equal(s.additionalProperties, false);
  assert.deepEqual(s.required, ["a", "b"]);
  assert.equal(s.properties.b.additionalProperties, false);
  assert.deepEqual(s.properties.b.required, ["c"]);
});

test("episode runs one valid tool call as llm and logs its reason", async () => {
  const { arch, adapter, commands } = makeArchitect({ script: [{ calls: [call("Mitosis_splitModule", { module: "fraud", replicas: 2, reason: "fraud is hot" })] }] });
  const res = await arch.episode({ kind: "split", module: "fraud", replicas: 2, rationale: "busy 55%" });
  assert.equal(res.outcome, "acted");
  assert.deepEqual(commands.calls[0].slice(0, 3), ["split", "fraud", 2]);
  const ctx = commands.calls[0][3];
  assert.equal(ctx.actor, "llm");
  assert.equal(ctx.reason, "fraud is hot");
  assert.equal(ctx.llm.provider, "groq");
  assert.equal(adapter.requests.length, 1, "one call per episode");
  const req = adapter.requests[0];
  assert.equal(req.toolChoice, "required");
  assert.equal(req.system, SYSTEM_PROMPT);
  assert.ok(req.turns[0].content.includes("SYSTEM DESCRIPTION"), "describeSystem goes in the request");
  assert.ok(req.turns[0].content.includes("split fraud"), "the policy hint goes in the request");
  assert.deepEqual(req.tools.map((t) => t.name).sort(), ["Mitosis_mergeModule", "Mitosis_scaleModule", "Mitosis_scaleWorkers", "Mitosis_splitModule", "hold"]);
  assert.ok(arch.transcript(10).some((e) => e.role === "tool" && e.text.includes("splitModule")));
});

test("hold writes a hold record", async () => {
  const { arch, commands } = makeArchitect({ script: [{ calls: [call("hold", { reason: "load is falling anyway" })] }] });
  const res = await arch.episode(null);
  assert.equal(res.outcome, "held");
  assert.equal(commands.calls.length, 0);
  assert.equal(commands.records.length, 1);
  assert.deepEqual([commands.records[0].actor, commands.records[0].kind, commands.records[0].reason], ["llm", "hold", "load is falling anyway"]);
});

test("a text-only answer counts as a hold", async () => {
  const { arch, commands } = makeArchitect({ script: [{ calls: [], text: "I would wait." }] });
  assert.equal((await arch.episode(null)).outcome, "held");
  assert.equal(commands.records[0].kind, "hold");
});

test("invalid arguments twice → held, and the error is sent back once", async () => {
  const bad = { calls: [call("Mitosis_splitModule", { module: "nope", replicas: 9, reason: "x" })] };
  const { arch, adapter, commands } = makeArchitect({ script: [bad, bad, bad] });
  const res = await arch.episode(null);
  assert.equal(res.outcome, "held");
  assert.equal(adapter.requests.length, 2);
  const retryTurns = adapter.requests[1].turns;
  assert.ok(retryTurns.some((t) => t.role === "tool" && /module/.test(t.content)), "the validation error goes back to the model");
  assert.equal(commands.calls.length, 0);
});

test("domain rules: a pinned or cooling module is refused without running", async () => {
  const commands = fakeCommands();
  commands.pins.add("fraud");
  const split = { calls: [call("Mitosis_splitModule", { module: "fraud", replicas: 2, reason: "x" })] };
  const { arch } = makeArchitect({ commands, script: [split, split] });
  assert.equal((await arch.episode(null)).outcome, "held");
  assert.equal(commands.calls.length, 0);
});

test("429 → held, and canCall stays false until retry-after has passed", async () => {
  const err = Object.assign(new Error("429 rate limited"), { status: 429, headers: { "retry-after": "20" } });
  const budget = new Budget({ minIntervalMs: 0 });
  const { arch } = makeArchitect({ script: [err], budget, nowMs: 1_000_000 });
  const res = await arch.episode(null);
  assert.equal(res.outcome, "held");
  assert.equal(budget.canCall(1_000_000 + 19_000), false);
  assert.equal(budget.canCall(1_000_000 + 20_001), true);
});

test("429 insufficient_quota (no credits) → held for 10 min and the transcript names billing, not a rate limit", async () => {
  const err = Object.assign(new Error("429 You have no credits remaining. Add credits to continue using the API."), {
    status: 429, code: "insufficient_quota", headers: {},
  });
  const budget = new Budget({ minIntervalMs: 0 });
  const { arch } = makeArchitect({ script: [err], budget, nowMs: 1_000_000 });
  const res = await arch.episode(null);
  assert.equal(res.outcome, "held");
  assert.equal(budget.canCall(1_000_000 + 60_000), false, "a 30 s retry cannot fix billing");
  assert.equal(budget.canCall(1_000_000 + 600_001), true);
  const last = arch.transcript(5).at(-1);
  assert.equal(last.role, "error");
  assert.match(last.text, /no API credits/);
  assert.doesNotMatch(last.text, /rate limited/);
});

test("Budget: min interval, session cap, quota headers", () => {
  const b = new Budget({ minIntervalMs: 8000, maxCalls: 2, maxSessionMs: 60000 });
  assert.equal(b.canCall(0), true);
  b.noteCall(0);
  assert.equal(b.canCall(7999), false);
  assert.equal(b.canCall(8000), true);
  b.noteCall(8000);
  assert.equal(b.canCall(20000), false, "session cap");
  assert.equal(b.expired(20000), true);
  b.noteHeaders({ "x-ratelimit-remaining-requests": "990", "x-ratelimit-remaining-tokens": "7000" });
  assert.deepEqual(b.quota, { remainingRequests: 990, remainingTokens: 7000, callsLeft: 0 });
  b.startSession(100000);
  assert.equal(b.quota.callsLeft, 2);
  assert.equal(b.expired(100000 + 60001), true, "15-minute style session limit");
});

test("keys never reach the log", async () => {
  const lines = [];
  const err = new Error("401 bad key sk-test-123 rejected");
  const { arch } = makeArchitect({ script: [err], log: (...a) => lines.push(a.join(" ")), provider: { provider: "openai", model: "m", apiKey: "sk-test-123" } });
  const res = await arch.episode(null);
  assert.equal(res.outcome, "failed");
  const all = lines.join("\n") + JSON.stringify(arch.transcript(50)) + JSON.stringify(arch.publicState());
  assert.ok(!all.includes("sk-test-123"), all);
  assert.ok(all.includes("***"));
});

test("ask sends describeSystem up front and stops after 4 rounds", async () => {
  const commands = fakeCommands();
  const { arch, adapter } = makeArchitect({ commands, script: (i) => ({ calls: [call("Mitosis_describeSystem", {}, `c${i}`)] }) });
  const id = await arch.ask("why is p99 high?");
  assert.equal(typeof id, "string");
  await arch.idle();
  assert.equal(adapter.requests.length, 4);
  assert.ok(adapter.requests[0].turns[0].content.includes("SYSTEM DESCRIPTION"));
  assert.ok(adapter.requests[0].turns[0].content.includes("why is p99 high?"));
  assert.equal(adapter.requests[0].toolChoice, "auto");
  assert.ok(adapter.requests[0].tools.some((t) => t.name === "Mitosis_pinModule"));
  assert.ok(!adapter.requests[0].tools.some((t) => t.name === "hold"));
  const entries = arch.transcript(50).filter((e) => e.askId === id);
  assert.ok(entries.some((e) => e.role === "question"));
  assert.ok(entries.some((e) => e.role === "answer"));
});

test("ask: a change it makes runs as actor ask (which pins), then the text answer lands in the transcript", async () => {
  const commands = fakeCommands();
  const { arch } = makeArchitect({ commands, script: [{ calls: [call("Mitosis_splitModule", { module: "recommend", replicas: 2, reason: "asked" })] }, { calls: [], text: "Done: recommend runs in 2 replicas." }] });
  await arch.ask("Isolate recommend into 2 replicas");
  await arch.idle();
  assert.deepEqual(commands.calls[0].slice(0, 3), ["split", "recommend", 2]);
  assert.equal(commands.calls[0][3].actor, "ask");
  assert.ok(arch.transcript(50).some((e) => e.role === "answer" && e.text.includes("2 replicas")));
});

test("shouldStartEpisode: policy hint, p99 above 0.8 × SLO, busy-share band crossing, load jump; never while in flight or over budget", () => {
  const base = { e2e: { p99: 40, ratePerS: 140 }, offeredPerS: 140, sloOk: true, modules: { fraud: { busyShare: 0.2 } } };
  const { arch } = makeArchitect({ script: [] });
  assert.equal(arch.shouldStartEpisode(base, null, 0), false, "quiet");
  assert.equal(arch.shouldStartEpisode(base, { kind: "split", module: "fraud" }, 1000), true, "policy hint");
  assert.equal(arch.shouldStartEpisode({ ...base, e2e: { p99: 125, ratePerS: 140 } }, null, 2000), true, "p99 > 120");
  assert.equal(arch.shouldStartEpisode({ ...base, modules: { fraud: { busyShare: 0.35 } } }, null, 3000), true, "crossed 0.30");
  assert.equal(arch.shouldStartEpisode({ ...base, modules: { fraud: { busyShare: 0.36 } } }, null, 4000), false, "same band");
  assert.equal(arch.shouldStartEpisode({ ...base, modules: { fraud: { busyShare: 0.36 } }, offeredPerS: 300 }, null, 5000), true, "load +100% in 15 s");
  const inflight = makeArchitect({ script: [], state: { inFlight: true } }).arch;
  assert.equal(inflight.shouldStartEpisode(base, { kind: "split" }, 0), false);
  const capped = makeArchitect({ script: [], budget: new Budget({ minIntervalMs: 8000 }) });
  capped.budget.noteCall(0);
  assert.equal(capped.arch.shouldStartEpisode(base, { kind: "split" }, 1000), false);
});

test("buildEpisodeMessage carries description, hint, pins and cooldowns", () => {
  const m = buildEpisodeMessage({ description: "DESC", hint: { kind: "split", module: "fraud", replicas: 2, rationale: "busy" }, pins: ["pricing"], cooldowns: { fraud: 12 } });
  for (const s of ["DESC", "split fraud", "pricing", "fraud", "12"]) assert.ok(m.includes(s), s);
});

test("chat adapter: parallel_tool_calls false, tools as functions, assistant turn appended for the tool round", async () => {
  const sent = [];
  const client = { chat: { completions: { create: (req) => { sent.push(req); return { withResponse: async () => ({ data: { choices: [{ message: { content: null, tool_calls: [{ id: "t1", function: { name: "hold", arguments: "{\"reason\":\"r\"}" } }] } }], usage: { prompt_tokens: 7, completion_tokens: 3 } }, response: { headers: { "x-ratelimit-remaining-requests": "5" } } }) }; } } } };
  const a = require("../src/architect/adapters/chat-completions").createAdapter({ apiKey: "k", model: "m", client });
  const res = await a.step({ system: "S", turns: [a.userTurn("u")], tools: [HOLD_TOOL], toolChoice: "required" });
  assert.equal(sent[0].parallel_tool_calls, false);
  assert.equal(sent[0].tool_choice, "required");
  assert.deepEqual(sent[0].messages[0], { role: "system", content: "S" });
  assert.equal(sent[0].tools[0].function.name, "hold");
  assert.deepEqual(res.calls[0], { id: "t1", name: "hold", rawArgs: "{\"reason\":\"r\"}", args: { reason: "r" } });
  assert.deepEqual(res.usage, { input: 7, output: 3 });
  assert.equal(res.append[0].role, "assistant");
  assert.deepEqual(a.toolResult(res.calls[0], "ok"), { role: "tool", tool_call_id: "t1", content: "ok" });
});

test("responses adapter: strict tools, and the second round sends only new items with previous_response_id", async () => {
  const sent = [];
  let n = 0;
  const client = { responses: { create: (req) => { sent.push(JSON.parse(JSON.stringify(req))); return { withResponse: async () => ({ data: { id: `r${++n}`, output: [{ type: "function_call", call_id: "c9", name: "Mitosis_describeSystem", arguments: "{}" }], output_text: "", usage: { input_tokens: 9, output_tokens: 2 } }, response: { headers: {} } }) }; } } };
  const a = require("../src/architect/adapters/responses").createAdapter({ apiKey: "k", model: "m", client });
  const { defs } = mcpToolsToFunctions(MCP_TOOLS, { allow: ["getDecisionLog"], schemas: toolSchemas(MODULES) });
  const state = {};
  const turns = [a.userTurn("q")];
  const r1 = await a.step({ system: "S", turns, tools: defs, toolChoice: "auto", state });
  assert.equal(sent[0].tools[0].strict, true);
  assert.equal(sent[0].tools[0].parameters.additionalProperties, false);
  assert.equal(sent[0].previous_response_id, undefined);
  turns.push(a.toolResult(r1.calls[0], "result"));
  await a.step({ system: "S", turns, tools: defs, toolChoice: "auto", state });
  assert.equal(sent[1].previous_response_id, "r1");
  assert.deepEqual(sent[1].input, [{ type: "function_call_output", call_id: "c9", output: "result" }]);
});

test("a model that rejects tool_choice required is retried with auto", async () => {
  const commands = fakeCommands();
  const err = Object.assign(new Error("400 tool_choice 'required' is not supported"), { status: 400 });
  const { arch, adapter } = makeArchitect({ commands, script: [err, { calls: [call("hold", { reason: "fine" })] }] });
  assert.equal((await arch.episode(null)).outcome, "held");
  assert.deepEqual(adapter.requests.map((r) => r.toolChoice), ["required", "auto"]);
});
