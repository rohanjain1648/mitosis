"use strict";
// Picks the LLM provider from the environment (spec §5.5 Providers). Never logs the key.

const GROQ_BASE_URL = "https://api.groq.com/openai/v1";
const DEFAULT_MODELS = { groq: "openai/gpt-oss-120b", openai: "gpt-6.2-sol" };
const DEFAULT_API = { groq: "chat", openai: "responses" };

const t = (v) => (typeof v === "string" ? v.trim() : "");

function resolveProvider(env = process.env) {
  const keys = { groq: t(env.GROQ_API_KEY), openai: t(env.OPENAI_API_KEY) };
  const provider = t(env.LLM_PROVIDER).toLowerCase() || (keys.groq ? "groq" : keys.openai ? "openai" : "");
  if (!(provider in keys) || !keys[provider]) return null;
  const api = t(env.LLM_API).toLowerCase() || DEFAULT_API[provider];
  return {
    provider,
    model: t(env.LLM_MODEL) || DEFAULT_MODELS[provider],
    api: api === "responses" ? "responses" : "chat",
    baseURL: t(env.LLM_BASE_URL) || (provider === "groq" ? GROQ_BASE_URL : undefined),
    apiKey: keys[provider],
  };
}

module.exports = { resolveProvider, GROQ_BASE_URL, DEFAULT_MODELS };
