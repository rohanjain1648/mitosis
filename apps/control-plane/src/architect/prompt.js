"use strict";
// Prompt text for the LLM architect. Only synthetic metrics go in (spec §5.5).

const SYSTEM_PROMPT = [
  "You are the placement architect of Mitosis, a live polyglot backend (Node flow, Python fraud and recommend, Java pricing).",
  "Every module can run embedded (in-process, through Graftcode's in-memory runtime) or extracted into gateway replicas.",
  "Goal: keep end-to-end p99 under the SLO with the fewest processes. Extracting a module frees worker time but adds a network hop per call;",
  "merging removes processes and hops but puts the module's cost back on the worker.",
  "You get the live system description, pins, cooldowns, and the deterministic policy's would-be action as a hint. You may follow the hint, do something else, or hold.",
  "Answer with exactly one tool call. Mutating tools need a one-sentence reason grounded in the numbers you were given.",
  "Never move a pinned module or one that is cooling down.",
].join(" ");

const ASK_PROMPT = [
  "You are the placement architect of Mitosis, answering an operator's question about the live system.",
  "The current system description is in the first message. Use tools only when the answer needs fresh data or the operator asked for a change;",
  "call one tool at a time. Then answer in plain text, in at most five sentences, citing the numbers that matter.",
].join(" ");

function hintText(hint) {
  if (!hint) return "none (the policy would not act right now)";
  const what = [hint.kind, hint.module, hint.replicas ? `→ ${hint.replicas} replica${hint.replicas > 1 ? "s" : ""}` : ""].filter(Boolean).join(" ");
  return hint.rationale ? `${what}: ${hint.rationale}` : what;
}

function buildEpisodeMessage({ description, hint, pins = [], cooldowns = {} }) {
  const cool = Object.entries(cooldowns).filter(([, s]) => s > 0).map(([m, s]) => `${m} (${Math.ceil(s)} s left)`);
  return [
    description,
    "",
    `Pinned (do not move): ${pins.length ? pins.join(", ") : "none"}.`,
    `Cooling down (do not move): ${cool.length ? cool.join(", ") : "none"}.`,
    `Policy hint: ${hintText(hint)}.`,
    "",
    "Decide now: one placement tool call, or hold(reason).",
  ].join("\n");
}

function buildAskMessage({ description, question }) {
  return `${description}\n\nOperator question: ${question}`;
}

module.exports = { SYSTEM_PROMPT, ASK_PROMPT, buildEpisodeMessage, buildAskMessage, hintText };
