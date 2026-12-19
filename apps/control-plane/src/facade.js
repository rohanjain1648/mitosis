"use strict";
// The Mitosis facade: static methods that are at once a browser-Graft API for the UI and MCP tools
// for agents (spec §5.7). Every method returns a string; mutating ones return {ok, message, migrationId?} JSON.
const runtime = require("./runtime");

const ext = (reason) => ({ actor: "external", reason: reason == null ? "" : String(reason) });
const json = (x) => JSON.stringify(x);

// Mutating calls: the result goes back to the caller and into the snapshot (a browser Graft gets a remote
// Promise reference from an async method, so it reads the outcome from the next getSnapshot instead).
async function act(op, fn) {
  let out;
  try {
    out = await fn(runtime.get());
  } catch (e) {
    out = { ok: false, message: e && e.message ? e.message : String(e) };
  }
  try {
    const rt = runtime.get();
    if (rt && typeof rt.noteResult === "function") rt.noteResult(op, out);
  } catch {}
  return json(out);
}

// Reads are synchronous so every Graft consumer gets the value itself.
function read(fn) {
  try {
    return json(fn(runtime.get()));
  } catch (e) {
    return json({ ok: false, message: e && e.message ? e.message : String(e) });
  }
}

class Mitosis {
  /** Full live state for the UI: metrics, placement, processes, decisions, migrations, architect transcript. @returns {string} JSON */
  static getSnapshot() {
    return read((rt) => rt.snapshot());
  }

  /** Agent-oriented Markdown summary: modules and languages, placement, metrics, SLO, pins, cooldowns, advice, actions. @returns {string} */
  static describeSystem() {
    try {
      return runtime.get().describe();
    } catch (e) {
      return `Mitosis is not available: ${e.message}`;
    }
  }

  /** Recent decision records with caller, reason and observed effect. @param {number} limit @returns {string} JSON */
  static getDecisionLog(limit) {
    return read((rt) => {
      const n = Number(limit);
      return rt.decisions(Number.isInteger(n) && n > 0 ? Math.min(n, 200) : 20);
    });
  }

  /** Extract a module into N gg replicas (1-6). @param {string} module @param {number} replicas @param {string} reason @returns {Promise<string>} JSON */
  static async splitModule(module, replicas, reason) {
    return act("splitModule", (rt) => rt.commands.split(String(module), Number(replicas), ext(reason)));
  }

  /** Bring a module back in-process. @param {string} module @param {string} reason @returns {Promise<string>} JSON */
  static async mergeModule(module, reason) {
    return act("mergeModule", (rt) => rt.commands.merge(String(module), ext(reason)));
  }

  /** Change the replica count of an extracted module (1-6). @param {string} module @param {number} replicas @param {string} reason @returns {Promise<string>} JSON */
  static async scaleModule(module, replicas, reason) {
    return act("scaleModule", (rt) => rt.commands.scale(String(module), Number(replicas), ext(reason)));
  }

  /** Change the checkout worker count (1-8). @param {number} count @param {string} reason @returns {Promise<string>} JSON */
  static async scaleWorkers(count, reason) {
    return act("scaleWorkers", (rt) => rt.commands.scaleWorkers(Number(count), ext(reason)));
  }

  /** Apply a whole placement {workers, modules:{m:{mode, replicas?}}} in one migration. @param {string} planJson @param {string} reason @returns {Promise<string>} JSON */
  static async applyPlan(planJson, reason) {
    return act("applyPlan", (rt) => rt.commands.applyPlan(String(planJson), ext(reason)));
  }

  /** Set the open-loop order arrival rate (0-5000 orders/s). @param {number} ordersPerSecond @returns {Promise<string>} JSON */
  static async setLoad(ordersPerSecond) {
    return act("setLoad", (rt) => rt.commands.setLoad(Number(ordersPerSecond)));
  }

  /** Run a scenario: steady, flash-sale, night or chaos. @param {string} name @returns {Promise<string>} JSON */
  static async runScenario(name) {
    return act("runScenario", (rt) => rt.commands.runScenario(String(name)));
  }

  /** Autopilot mode: off, policy or llm (llm needs a key). @param {string} mode @returns {Promise<string>} JSON */
  static async setAutopilot(mode) {
    return act("setAutopilot", (rt) => rt.commands.setAutopilot(String(mode)));
  }

  /** Freeze a module's placement; autopilots leave it alone and only advise. @param {string} module @param {string} reason @returns {Promise<string>} JSON */
  static async pinModule(module, reason) {
    return act("pinModule", (rt) => rt.commands.pin(String(module), ext(reason)));
  }

  /** Let the autopilot manage a module again. @param {string} module @returns {Promise<string>} JSON */
  static async unpinModule(module) {
    return act("unpinModule", (rt) => rt.commands.unpin(String(module), ext("")));
  }

  /** Apply a policy advice record and unpin its module. @param {string} adviceId @returns {Promise<string>} JSON */
  static async acceptAdvice(adviceId) {
    return act("acceptAdvice", (rt) => rt.commands.acceptAdvice(String(adviceId), ext("")));
  }

  /** Inject a fault into replica 0 of an extracted module: kill-replica, slow-replica or clear. @param {string} module @param {string} kind @returns {Promise<string>} JSON */
  static async injectFault(module, kind) {
    return act("injectFault", (rt) => rt.commands.injectFault(String(module), String(kind)));
  }

  /** Ask the LLM architect a question (needs a key); returns a transcript id. @param {string} question @returns {Promise<string>} JSON */
  static async askArchitect(question) {
    return act("askArchitect", async (rt) => {
      if (!rt.architect) return { ok: false, message: "no LLM key configured: put GROQ_API_KEY or OPENAI_API_KEY in .env" };
      const id = await rt.architect.ask(String(question));
      return { ok: true, message: "asked; the answer streams into the architect transcript", transcriptId: id };
    });
  }

  /** Back to the monolith with steady load, cleared stats and no pins. @returns {Promise<string>} JSON */
  static async resetDemo() {
    return act("resetDemo", (rt) => rt.commands.reset());
  }
}

module.exports = { Mitosis };
