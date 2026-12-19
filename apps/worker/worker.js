"use strict";
// Checkout worker: forked by the control plane, runs the workload flow over Graft proxies.
const path = require("node:path");
const fs = require("node:fs");
const { performance } = require("node:perf_hooks");
const P = require("./src/protocol");
const { loadGrafts, warmAndDigest } = require("./src/grafts");
const { makeProxies } = require("./src/proxies");
const { startLoopStats } = require("./src/loopstats");

// Graft SDK chatter goes through console.log; IPC carries the real output.
console.log = () => {};

const send = (msg) => { if (process.connected) process.send(msg); };
let loaded = null;
let flow = null;
let draining = false;
let inFlight = 0;
let completed = 0;
let drainWaiter = null;
let stopStats = () => {};

stopStats = startLoopStats(send, P.STATS_INTERVAL_MS);

async function onInit(msg) {
  const t0 = performance.now();
  const manifest = JSON.parse(fs.readFileSync(msg.manifestPath, "utf8"));
  flow = require(path.resolve(path.dirname(msg.manifestPath), manifest.flow || "flow.js"));
  loaded = loadGrafts(msg.grafts);
  const digests = await warmAndDigest(loaded);
  send({ type: P.READY, workerId: msg.workerId, warmupMs: performance.now() - t0, digests });
}

async function onOrder(msg) {
  if (!loaded || draining) {
    send({ type: P.RESULT, id: msg.id, ok: false, timings: {}, flowMs: 0, error: draining ? "draining" : "not initialised" });
    return;
  }
  inFlight++;
  const timings = {};
  const t0 = performance.now();
  try {
    const g = makeProxies(loaded, timings, { callTimeoutMs: Number(process.env.MITOSIS_CALL_TIMEOUT_MS) || 2000 });
    const { decision, amount } = await flow.placeOrder(msg.order, g);
    send({ type: P.RESULT, id: msg.id, ok: true, decision, amount, timings, flowMs: performance.now() - t0 });
  } catch (e) {
    send({ type: P.RESULT, id: msg.id, ok: false, timings, flowMs: performance.now() - t0, error: String(e && e.message || e).slice(0, 300), errorModule: e && e.mitosisModule });
  } finally {
    inFlight--;
    completed++;
    if (drainWaiter && inFlight === 0) drainWaiter();
  }
}

async function onDrain(msg) {
  draining = true;
  if (inFlight > 0) {
    await new Promise((resolve) => {
      const t = setTimeout(resolve, msg.timeoutMs ?? 5000);
      drainWaiter = () => { clearTimeout(t); resolve(); };
    });
  }
  stopStats();
  process.send({ type: P.DRAINED, completed }, () => process.exit(0));
}

process.on("message", (msg) => {
  if (msg.type === P.ORDER) return void onOrder(msg);
  if (msg.type === P.INIT) {
    return void onInit(msg).catch((e) => {
      send({ type: P.FATAL, error: String(e && e.stack || e).slice(0, 800) });
      setTimeout(() => process.exit(1), 50);
    });
  }
  if (msg.type === P.DRAIN) return void onDrain(msg);
  if (msg.type === P.CALIBRATE) {
    return void require("../control-plane/src/calibrate").calibrate(loaded, msg.n || 200)
      .then((serviceMs) => send({ type: P.CALIBRATION, serviceMs }))
      .catch((e) => send({ type: P.CALIBRATION, serviceMs: null, error: String(e && e.message || e) }));
  }
});
process.on("disconnect", () => process.exit(0));
