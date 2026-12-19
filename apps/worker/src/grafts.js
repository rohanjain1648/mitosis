"use strict";
// Loads one Graft copy per { copyName, config } entry and computes warm-up digests.
const crypto = require("node:crypto");
const { fakeModule } = require("./fakes");
const { makeProxies } = require("./proxies");
const path = require("node:path");
const os = require("node:os");

const DEFAULT_ENV = {
  HYPERTUBE_KEY: "f7GZ-De6k-Mx4p-t7FN-q5DC",
  // The supervisor always passes this; the fallback is where the python.org installer puts it.
  HYPERTUBE_PYTHON_RUNTIME_PATH: path.win32.join(process.env.LOCALAPPDATA || path.win32.join(os.homedir(), "AppData", "Local"), "Programs", "Python", "Python312", "python312.dll"),
};

function quiet(fn) {
  const original = console.log;
  console.log = () => {};
  try { return fn(); } finally { console.log = original; }
}

function loadCopy(m, i, { copyName, config }) {
  if (process.env.MITOSIS_FAKE_GRAFTS === "1") return fakeModule(m);
  for (const [k, v] of Object.entries(DEFAULT_ENV)) process.env[k] ??= v;
  return quiet(() => {
    const mod = require(`@mitosis-graft/${m}-${i}`);
    mod.GraftConfig.graftName = copyName;
    mod.GraftConfig.setConfig(config);
    mod.GraftConfig.stateless = true;
    return mod;
  });
}

function loadGrafts(spec) {
  const loaded = {};
  for (const [m, copies] of Object.entries(spec)) {
    if (copies.length > 6) throw new Error(`module ${m}: at most 6 copies (got ${copies.length})`);
    const mods = copies.map((c, i) => loadCopy(m, i, c));
    const embedded = copies.map((c) => process.env.MITOSIS_FAKE_GRAFTS === "1" || /host=inMemory/i.test(c.config));
    loaded[m] = { classes: Object.keys(mods[0]).filter((k) => k !== "GraftConfig" && k !== "default" && k !== "__esModule"), copies: mods, embedded };
  }
  return loaded;
}

const DIGEST_N = 50;
const COUNTRIES = ["DE", "US", "IN", "BR", "NG", "FR", "JP", "GB"];
const sku = (i) => `SKU-${String((i * 47) % 1000).padStart(4, "0")}`;
const DIGEST_INPUTS = {
  FraudScorer: (g, i) => g.FraudScorer.score(10 + i * 37.5, 1 + (i % 5), COUNTRIES[i % COUNTRIES.length], i * 13, i % 12),
  Recommender: (g, i) => g.Recommender.suggest(sku(i), 4),
  PricingEngine: async (g, i) => [await g.PricingEngine.quote(sku(i), 1 + (i % 3) + (i % 7 === 0 ? 10 : 0), ["basic", "silver", "gold"][i % 3]),
    await g.PricingEngine.shippingCost(["A", "B", "C"][i % 3], 100 + i * 350)],
};

// Warm every copy with whoami(), then digest 50 fixed inputs per module (parity check, Task 20).
// A copy that fails its warm-up (its replica died mid-migration, say) is left out of the digest: the
// worker still starts, its orders to that copy fail fast and count as errors, and the heal brings the
// port back. Only a module with no live copy at all fails the warm-up.
async function warmAndDigest(loaded, opts = {}) {
  const digests = {};
  for (const [m, entry] of Object.entries(loaded)) {
    const warm = await Promise.allSettled(entry.copies.map((copy) => Promise.all(entry.classes
      .filter((c) => typeof copy[c].whoami === "function").map((c) => quiet(() => copy[c].whoami())))));
    const live = warm.map((r, i) => (r.status === "fulfilled" ? i : -1)).filter((i) => i >= 0);
    if (!live.length) throw new Error(`module ${m}: no copy answered its warm-up (${warm[0].reason?.message ?? "error"})`);
    const liveEntry = { ...entry, copies: live.map((i) => entry.copies[i]), embedded: live.map((i) => entry.embedded[i]) };
    const g = makeProxies({ [m]: liveEntry }, {}, { callTimeoutMs: opts.callTimeoutMs ?? 10000 });
    const out = [];
    for (const cls of entry.classes) {
      const input = DIGEST_INPUTS[cls];
      if (!input) continue;
      for (let i = 0; i < DIGEST_N; i++) out.push(await retry(() => input(g, i), live.length));
    }
    digests[m] = crypto.createHash("sha1").update(JSON.stringify(out)).digest("hex");
  }
  return digests;
}

// The proxies round-robin, so each retry goes to the next live copy.
async function retry(fn, tries) {
  for (let k = 1; ; k++) {
    try { return await fn(); } catch (e) { if (k >= tries) throw e; }
  }
}

module.exports = { loadGrafts, warmAndDigest, quiet };
