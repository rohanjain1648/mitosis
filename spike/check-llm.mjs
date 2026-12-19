// R9: one function-calling request to Groq (Chat Completions) or OpenAI (Responses API).
// Reads .env if present. Never prints a key. With no key: prints "SKIPPED: no key" and exits 0.
// Usage: node spike/check-llm.mjs
import { createRequire } from "node:module";
import { existsSync } from "node:fs";
import path from "node:path";
import { REPO } from "./lib/gg.mjs";

const envFile = path.join(REPO, ".env");
if (existsSync(envFile)) process.loadEnvFile(envFile);

const groqKey = process.env.GROQ_API_KEY?.trim();
const openaiKey = process.env.OPENAI_API_KEY?.trim();
const provider = (process.env.LLM_PROVIDER?.trim() || (groqKey ? "groq" : openaiKey ? "openai" : "")).toLowerCase();
const key = provider === "groq" ? groqKey : provider === "openai" ? openaiKey : "";
if (!key) {
  console.log("SKIPPED: no key (put GROQ_API_KEY or OPENAI_API_KEY in .env)");
  process.exit(0);
}

const requireCaller = createRequire(path.join(REPO, "spike", "caller", "package.json"));
const OpenAI = requireCaller("openai").default ?? requireCaller("openai");
const model = process.env.LLM_MODEL?.trim() || (provider === "groq" ? "openai/gpt-oss-120b" : "gpt-6.2-sol");
const baseURL = process.env.LLM_BASE_URL?.trim() || (provider === "groq" ? "https://api.groq.com/openai/v1" : undefined);
const client = new OpenAI({ apiKey: key, baseURL, maxRetries: 0, timeout: 15000 });

const system =
  "You are the placement architect for a checkout backend. Call exactly one tool. " +
  "Split a module when its busy share is high and p99 is near the SLO; hold when nothing needs to change.";
const state =
  "SLO p99 150 ms. Load 900 orders/s. Modules: fraud busy share 0.62, p99 141 ms, 1 replica, in-process; " +
  "pricing busy share 0.08; recommend busy share 0.11. Cooldowns: none active. Max replicas 6.";

const params = {
  splitModule: {
    type: "object",
    properties: {
      module: { type: "string", enum: ["fraud", "pricing", "recommend"] },
      replicas: { type: "integer", minimum: 1, maximum: 6 },
      reason: { type: "string" },
    },
    required: ["module", "replicas", "reason"],
    additionalProperties: false,
  },
  hold: { type: "object", properties: { reason: { type: "string" } }, required: ["reason"], additionalProperties: false },
};
const descriptions = { splitModule: "Move a module out of process onto N gateway replicas.", hold: "Change nothing this time." };

const t0 = performance.now();
let calls, headers;
try {
  if (provider === "groq") {
    const { data, response } = await client.chat.completions
      .create({
        model,
        messages: [{ role: "system", content: system }, { role: "user", content: state }],
        tools: Object.keys(params).map((name) => ({ type: "function", function: { name, description: descriptions[name], parameters: params[name] } })),
        tool_choice: "required",
      })
      .withResponse();
    headers = response.headers;
    calls = (data.choices[0].message.tool_calls ?? []).map((c) => ({ name: c.function.name, arguments: c.function.arguments }));
  } else {
    const { data, response } = await client.responses
      .create({
        model,
        instructions: system,
        input: state,
        tools: Object.keys(params).map((name) => ({ type: "function", name, description: descriptions[name], parameters: params[name], strict: true })),
        tool_choice: "required",
        parallel_tool_calls: false,
      })
      .withResponse();
    headers = response.headers;
    calls = data.output.filter((o) => o.type === "function_call").map((c) => ({ name: c.name, arguments: c.arguments }));
  }
} catch (e) {
  // Error messages from the SDK never contain the key, but redact defensively.
  console.error(`FAIL (${provider} ${model}): ${String(e?.status ?? "")} ${String(e?.message ?? e).replaceAll(key, "<redacted>").slice(0, 500)}`);
  process.exit(1);
}
const ms = Math.round(performance.now() - t0);
const rate = {};
for (const h of ["x-ratelimit-remaining-requests", "x-ratelimit-remaining-tokens", "x-ratelimit-limit-requests", "x-ratelimit-limit-tokens"]) {
  if (headers?.get(h)) rate[h] = headers.get(h);
}
let parsedOk = calls.length === 1;
let parsed = null;
try {
  parsed = JSON.parse(calls[0]?.arguments ?? "");
} catch {
  parsedOk = false;
}
console.log(JSON.stringify({ provider, model, latencyMs: ms, toolCalls: calls.length, call: calls[0]?.name, arguments: parsed, rate }, null, 2));
process.exit(parsedOk ? 0 : 1);
