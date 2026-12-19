"use strict";
// Chat Completions adapter (Groq, or any OpenAI-compatible server via LLM_BASE_URL). Official `openai` SDK.

const parse = (s) => {
  try {
    const v = JSON.parse(s || "{}");
    return v && typeof v === "object" && !Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
};

function createAdapter({ apiKey, baseURL, model, timeoutMs = 15000, client }) {
  let c = client;
  const sdk = () => {
    if (!c) {
      const mod = require("openai");
      const OpenAI = mod.default || mod.OpenAI || mod;
      c = new OpenAI({ apiKey, baseURL, maxRetries: 0, timeout: timeoutMs });
    }
    return c;
  };
  return {
    api: "chat",
    userTurn: (text) => ({ role: "user", content: text }),
    toolResult: (call, text) => ({ role: "tool", tool_call_id: call.id, content: text }),
    async step({ system, turns, tools, toolChoice }) {
      const req = {
        model,
        messages: [{ role: "system", content: system }, ...turns],
        tools: tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.parameters } })),
        tool_choice: toolChoice,
        parallel_tool_calls: false,
      };
      const { data, response } = await sdk().chat.completions.create(req).withResponse();
      const msg = (data.choices && data.choices[0] && data.choices[0].message) || {};
      const toolCalls = msg.tool_calls || [];
      const calls = toolCalls.map((tc) => ({ id: tc.id, name: tc.function?.name, rawArgs: tc.function?.arguments || "", args: parse(tc.function?.arguments) }));
      const append = toolCalls.length ? [{ role: "assistant", content: msg.content || null, tool_calls: toolCalls }] : [];
      return { calls, text: msg.content || "", usage: { input: data.usage?.prompt_tokens ?? 0, output: data.usage?.completion_tokens ?? 0 }, headers: response?.headers, append };
    },
  };
}

module.exports = { createAdapter, parse };
