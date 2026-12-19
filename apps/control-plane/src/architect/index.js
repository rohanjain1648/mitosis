"use strict";
// Boot hook used by main.js: returns an Architect when a Groq/OpenAI key is configured, else null.

const { resolveProvider } = require("./provider");
const { Budget } = require("./budget");
const { Architect, COOLDOWN_MS } = require("./loop");
const { listTools } = require("./mcp");

const posInt = (v, d) => (Number.isInteger(Number(v)) && Number(v) > 0 ? Number(v) : d);

async function startArchitect({ commands, engine, describe, log = () => {}, env = process.env, mcpUrl, now = Date.now }) {
  const p = resolveProvider(env);
  if (!p) return null;
  const adapters = { chat: require("./adapters/chat-completions"), responses: require("./adapters/responses") };
  const adapter = adapters[p.api].createAdapter({ apiKey: p.apiKey, baseURL: p.baseURL, model: p.model, timeoutMs: 15000 });
  const budget = new Budget({ minIntervalMs: posInt(env.LLM_MIN_INTERVAL_MS, 8000), maxCalls: posInt(env.LLM_MAX_CALLS_PER_SESSION, 60) });
  const url = mcpUrl || `http://127.0.0.1:${env.MITOSIS_CP_PORT || 7000}/mcp`;
  let cached = null;
  const mcpTools = async () => (cached ||= await listTools(url).catch((e) => { cached = null; throw e; }));
  const getState = () => {
    const t = now();
    const cooldowns = {};
    for (const [m, at] of Object.entries(commands.lastMigratedAt || {})) cooldowns[m] = Math.max(0, (COOLDOWN_MS - (t - at)) / 1000);
    return { description: describe(), pins: [...(commands.pins || [])], cooldowns, inFlight: Boolean(engine.inFlight), sloP99Ms: engine.manifest?.slo?.p99Ms ?? 150 };
  };
  log(`architect: ${p.provider} ${p.model} (${p.api} API)`);
  return new Architect({
    adapter, commands, getState, budget, log, now, mcpTools,
    provider: { provider: p.provider, model: p.model, apiKey: p.apiKey },
    modules: Object.keys(engine.manifest.modules),
  });
}

module.exports = { startArchitect };
