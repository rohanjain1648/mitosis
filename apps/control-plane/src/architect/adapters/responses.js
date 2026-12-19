"use strict";
// OpenAI Responses adapter: strict function tools; a tool round continues with previous_response_id.

const { parse } = require("./chat-completions");
const { normaliseStrict } = require("../tools");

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
    api: "responses",
    userTurn: (text) => ({ role: "user", content: text }),
    toolResult: (call, text) => ({ type: "function_call_output", call_id: call.id, output: text }),
    // state (per conversation): { prevId, sent } — turns already held server-side are not resent.
    async step({ system, turns, tools, toolChoice, state = {} }) {
      const req = {
        model,
        instructions: system,
        tools: tools.map((t) => ({ type: "function", name: t.name, description: t.description, parameters: normaliseStrict(t.parameters), strict: true })),
        tool_choice: toolChoice,
        parallel_tool_calls: false,
        input: state.prevId ? turns.slice(state.sent || 0) : turns,
      };
      if (state.prevId) req.previous_response_id = state.prevId;
      const { data, response } = await sdk().responses.create(req).withResponse();
      state.prevId = data.id;
      state.sent = turns.length;
      const calls = (data.output || []).filter((o) => o.type === "function_call").map((o) => ({ id: o.call_id, name: o.name, rawArgs: o.arguments || "", args: parse(o.arguments) }));
      return { calls, text: data.output_text || "", usage: { input: data.usage?.input_tokens ?? 0, output: data.usage?.output_tokens ?? 0 }, headers: response?.headers, append: [] };
    },
  };
}

module.exports = { createAdapter };
