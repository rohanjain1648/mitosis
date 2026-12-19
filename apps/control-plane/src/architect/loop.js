"use strict";
// The LLM architect (spec §5.5): event-driven episodes (one call, one tool), and the ask box (up to 4 tool rounds).
// Every action runs through the same Commands layer as the facade, tagged actor "llm" (episodes) or "ask" (pins).

const { redact: redactEnv } = require("../env");
const { AUTOPILOT_TOOLS, ASK_TOOLS, MUTATING, HOLD_TOOL, toolSchemas, mcpToolsToFunctions, localTools, baseName, validateArgs } = require("./tools");
const { SYSTEM_PROMPT, ASK_PROMPT, buildEpisodeMessage, buildAskMessage, hintText } = require("./prompt");
const { header } = require("./budget");

const COOLDOWN_MS = 30000;
const MAX_ASK_ROUNDS = 4;
const MAX_TRANSCRIPT = 200;
const BANDS = [0.30, 0.45];
const LOAD_JUMP = 0.30;
const LOAD_WINDOW_MS = 15000;

const band = (x) => BANDS.filter((b) => (x || 0) > b).length;
const isTimeout = (e) => /timeout/i.test(e?.name || "") || /timed? ?out/i.test(e?.message || "");
const rejectsRequired = (e) => e?.status === 400 && /tool_choice|required/i.test(e?.message || "");

class Architect {
  constructor({ adapter, commands, getState, budget, log = () => {}, now = Date.now, provider = {}, mcpTools = async () => [], modules = ["fraud", "pricing", "recommend"], strict = false }) {
    Object.assign(this, { adapter, commands, getState, budget, now, provider, mcpTools, modules, strict });
    this.schemas = toolSchemas(modules);
    this._log = log;
    this.entries = [];
    this.seq = 0;
    this.running = false;
    this.work = Promise.resolve();
    this.bands = {};
    this.loads = [];
    this.forceAuto = false;
    this.mode = "policy";
  }

  // ---- public surface ----------------------------------------------------------------------------------------

  setMode(mode) {
    this.mode = mode;
    if (mode === "llm") this.budget.startSession(this.now());
  }

  expired(nowMs) {
    return this.budget.expired(nowMs);
  }

  publicState() {
    return { enabled: true, provider: this.provider.provider ?? null, model: this.provider.model ?? null, transcript: this.transcript(40), quota: this.budget.quota };
  }

  transcript(limit = 40) {
    return this.entries.slice(-limit);
  }

  idle() {
    return this.work;
  }

  shouldStartEpisode(signals, policyHint, nowMs) {
    const st = this.getState();
    const triggers = [];
    if (policyHint) triggers.push("hint");
    const slo = st.sloP99Ms ?? 150;
    if ((signals.e2e?.p99 ?? 0) > 0.8 * slo) triggers.push("p99");
    for (const [m, s] of Object.entries(signals.modules || {})) {
      const b = band(s.busyShare);
      if (this.bands[m] !== undefined && this.bands[m] !== b) triggers.push(`band:${m}`);
      this.bands[m] = b;
    }
    const load = signals.offeredPerS ?? signals.e2e?.ratePerS ?? 0;
    this.loads = this.loads.filter(([t]) => nowMs - t <= LOAD_WINDOW_MS);
    if (this.loads.some(([, r]) => Math.abs(load - r) / Math.max(r, 1) > LOAD_JUMP)) triggers.push("load");
    this.loads.push([nowMs, load]);
    if (!triggers.length || this.running || st.inFlight) return false;
    return this.budget.canCall(nowMs);
  }

  async episode(policyHint) {
    if (this.running) return { outcome: "held", record: null };
    this.running = true;
    const job = this._episode(policyHint).finally(() => { this.running = false; });
    this.work = job.catch(() => {});
    return job;
  }

  async ask(question) {
    const askId = `ask-${++this.seq}`;
    this._entry({ kind: "ask", askId, role: "question", text: String(question) });
    const job = this.work.then(() => this._ask(askId, String(question))).catch((e) => this._entry({ kind: "ask", askId, role: "error", text: this._redact(e?.message || String(e)) }));
    this.work = job;
    return askId;
  }

  // ---- internals ---------------------------------------------------------------------------------------------

  _redact(text) {
    let out = redactEnv(String(text ?? ""));
    const key = this.provider.apiKey;
    if (key && key.length >= 4) out = out.split(key).join("***");
    return out;
  }

  log(...parts) {
    this._log(this._redact(parts.join(" ")));
  }

  _entry(e) {
    const entry = { id: `t${++this.seq}`, at: this.now(), provider: this.provider.provider ?? null, model: this.provider.model ?? null, ...e, text: this._redact(e.text) };
    this.entries.push(entry);
    if (this.entries.length > MAX_TRANSCRIPT) this.entries.splice(0, this.entries.length - MAX_TRANSCRIPT);
    return entry;
  }

  async _tools(allow, withHold) {
    let tools;
    try {
      tools = await this.mcpTools();
    } catch (e) {
      this.log("architect: tools/list failed, using local definitions:", e?.message || e);
    }
    if (!tools || !tools.length) tools = localTools(allow);
    const { defs, nameMap } = mcpToolsToFunctions(tools, { allow, strict: this.strict, schemas: this.schemas });
    if (withHold) defs.push(HOLD_TOOL);
    return { defs, nameMap };
  }

  // One model call, with budget bookkeeping and the "required → auto" fallback for models that refuse it.
  async _step(conv, tools, toolChoice) {
    const t0 = this.now();
    const started = Date.now();
    this.budget.noteCall(t0);
    const choice = toolChoice === "required" && this.forceAuto ? "auto" : toolChoice;
    let res;
    try {
      res = await this.adapter.step({ system: conv.system, turns: conv.turns, tools: tools.defs, toolChoice: choice, state: conv.state });
    } catch (e) {
      if (choice === "required" && rejectsRequired(e)) {
        this.forceAuto = true;
        res = await this.adapter.step({ system: conv.system, turns: conv.turns, tools: tools.defs, toolChoice: "auto", state: conv.state });
      } else throw e;
    }
    if (res.headers) this.budget.noteHeaders(res.headers);
    res.latencyMs = Date.now() - started;
    for (const t of res.append || []) conv.turns.push(t);
    return res;
  }

  _failure(e, kind, extra = {}) {
    const msg = this._redact(e?.message || String(e));
    // OpenAI answers an account with no credits with a 429 too; a 30 s retry cannot fix billing.
    if (e?.status === 429 && (e.code === "insufficient_quota" || /no credits|insufficient_quota|exceeded your current quota/i.test(msg))) {
      this.budget.note429(600, this.now());
      this._entry({ kind, role: "error", text: "no API credits on this account (insufficient_quota); the policy decides. Add credits on the provider's billing page; the architect tries again in 10 min.", ...extra });
      this.log("architect: no API credits, holding 10 min");
      return "held";
    }
    if (e?.status === 429) {
      const ra = header(e.headers, "retry-after");
      this.budget.note429(ra, this.now());
      this._entry({ kind, role: "error", text: `rate limited (429); holding until retry-after ${ra ?? "30"} s`, ...extra });
      this.log("architect: 429, holding");
      return "held";
    }
    this._entry({ kind, role: "error", text: isTimeout(e) ? `timed out: ${msg}` : `error: ${msg}`, ...extra });
    this.log("architect: call failed:", msg);
    return "failed";
  }

  _llmMeta(res) {
    return { provider: this.provider.provider, model: this.provider.model, latencyMs: res.latencyMs, tokens: res.usage };
  }

  _hold(reason, res) {
    const text = this._redact(reason || "no reason given");
    const id = this.commands.log.add({ actor: "llm", kind: "hold", reason: text, llm: res ? this._llmMeta(res) : undefined });
    this._entry({ kind: "episode", role: "hold", text, latencyMs: res?.latencyMs, tokens: res?.usage });
    return { outcome: "held", record: { id, kind: "hold", reason: text } };
  }

  // Schema + domain rules (spec §5.5): known module, replicas 1..6, not pinned, not cooling, nothing in flight.
  _check(base, args, st, actor) {
    const schema = this.schemas[base];
    if (!schema) return `unknown tool ${base}`;
    const bad = validateArgs(args, schema);
    if (bad) return bad;
    if (MUTATING.has(base) && st.inFlight) return "a migration is in flight; try again later";
    if (actor === "llm" && args.module) {
      if ((st.pins || []).includes(args.module)) return `${args.module} is pinned`;
      if ((st.cooldowns || {})[args.module] > 0) return `${args.module} is cooling down`;
    }
    return null;
  }

  async _dispatch(base, args, ctx, st) {
    const c = this.commands;
    switch (base) {
      case "splitModule": return c.split(args.module, args.replicas, ctx);
      case "mergeModule": return c.merge(args.module, ctx);
      case "scaleModule": return c.scale(args.module, args.replicas, ctx);
      case "scaleWorkers": return c.scaleWorkers(args.count, ctx);
      case "pinModule": return c.pin(args.module, ctx);
      case "unpinModule": return c.unpin(args.module, ctx);
      case "acceptAdvice": return c.acceptAdvice(args.adviceId, ctx);
      case "describeSystem": return { ok: true, message: st.description };
      case "getDecisionLog": return { ok: true, message: JSON.stringify(c.log.list(args.limit ?? 10)) };
      default: return { ok: false, message: `unknown tool ${base}` };
    }
  }

  async _episode(policyHint) {
    const st = this.getState();
    const tools = await this._tools(AUTOPILOT_TOOLS, true);
    const conv = { system: SYSTEM_PROMPT, turns: [], state: {} };
    conv.turns.push(this.adapter.userTurn(buildEpisodeMessage({ description: st.description, hint: policyHint, pins: st.pins, cooldowns: st.cooldowns })));
    this._entry({ kind: "episode", role: "trigger", text: `episode — policy hint: ${hintText(policyHint)}` });
    for (let attempt = 0; attempt < 2; attempt++) {
      let res;
      try {
        res = await this._step(conv, tools, "required");
      } catch (e) {
        return { outcome: this._failure(e, "episode"), record: null };
      }
      const call = res.calls && res.calls[0];
      if (!call) return this._hold(res.text ? `no tool call: ${res.text}` : "no tool call", res);
      const original = tools.nameMap.get(call.name);
      if (call.name === HOLD_TOOL.name) return this._hold(call.args && call.args.reason, res);
      const base = original ? baseName(original) : null;
      const err = !base ? `unknown tool ${call.name}` : call.args === null ? `arguments are not valid JSON: ${String(call.rawArgs).slice(0, 200)}` : this._check(base, call.args, st, "llm");
      if (err) {
        this._entry({ kind: "episode", role: "tool", text: `${call.name} rejected: ${err}`, latencyMs: res.latencyMs, tokens: res.usage });
        if (attempt === 0) {
          conv.turns.push(this.adapter.toolResult(call, `error: ${err}. Fix the arguments or call hold.`));
          continue;
        }
        return this._hold(`invalid arguments twice: ${err}`, res);
      }
      const ctx = { actor: "llm", reason: String(call.args.reason || ""), llm: this._llmMeta(res), trigger: policyHint ? { hint: hintText(policyHint) } : undefined };
      this._entry({ kind: "episode", role: "tool", text: `${base}(${JSON.stringify(call.args)})`, latencyMs: res.latencyMs, tokens: res.usage });
      const out = await this._dispatch(base, call.args, ctx, st);
      this._entry({ kind: "episode", role: "result", text: `${out.ok ? "ok" : "refused"}: ${out.message}` });
      return { outcome: out.ok ? "acted" : "held", record: { tool: base, args: call.args, result: out } };
    }
    return this._hold("no valid answer", null);
  }

  async _ask(askId, question) {
    const nowMs = this.now();
    if (!this.budget.canAsk(nowMs)) {
      this._entry({ kind: "ask", askId, role: "answer", text: "The LLM budget is spent or rate-limited right now; try again shortly." });
      return;
    }
    const st = this.getState();
    const tools = await this._tools(ASK_TOOLS, false);
    const conv = { system: ASK_PROMPT, turns: [this.adapter.userTurn(buildAskMessage({ description: st.description, question }))], state: {} };
    for (let round = 1; round <= MAX_ASK_ROUNDS; round++) {
      let res;
      try {
        res = await this._step(conv, tools, "auto");
      } catch (e) {
        this._failure(e, "ask", { askId });
        return;
      }
      const calls = res.calls || [];
      if (!calls.length) {
        this._entry({ kind: "ask", askId, role: "answer", text: res.text || "(no answer)", latencyMs: res.latencyMs, tokens: res.usage });
        return;
      }
      for (const call of calls.slice(0, 1)) {
        const original = tools.nameMap.get(call.name);
        const base = original ? baseName(original) : null;
        const fresh = this.getState();
        const err = !base ? `unknown tool ${call.name}` : call.args === null ? "arguments are not valid JSON" : this._check(base, call.args, fresh, "ask");
        let text;
        if (err) text = `error: ${err}`;
        else {
          const out = await this._dispatch(base, call.args, { actor: "ask", reason: String(call.args.reason || `asked: ${question}`).slice(0, 300), llm: this._llmMeta(res) }, fresh);
          text = `${out.ok ? "ok" : "refused"}: ${out.message}`;
        }
        this._entry({ kind: "ask", askId, role: "tool", text: `${base || call.name}(${JSON.stringify(call.args)}) → ${text.slice(0, 400)}`, latencyMs: res.latencyMs, tokens: res.usage });
        conv.turns.push(this.adapter.toolResult(call, text.slice(0, 4000)));
      }
    }
    this._entry({ kind: "ask", askId, role: "answer", text: `(stopped after ${MAX_ASK_ROUNDS} tool rounds; see the tool results above)` });
  }
}

module.exports = { Architect, COOLDOWN_MS, MAX_ASK_ROUNDS };
