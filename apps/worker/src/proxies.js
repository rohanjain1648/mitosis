"use strict";
// Round-robin call proxies over the Graft copies of each module, with per-module timing and a timeout.
const { performance } = require("node:perf_hooks");

const SKIP = new Set(["length", "name", "prototype", "caller", "arguments"]);

function methodNames(cls) {
  const names = new Set();
  for (const k of Object.getOwnPropertyNames(cls)) if (!SKIP.has(k) && typeof cls[k] === "function") names.add(k);
  for (const k of Object.keys(cls)) if (typeof cls[k] === "function") names.add(k);
  return [...names];
}

function withTimeout(promise, ms, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timeout after ${ms} ms: ${label}`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function makeProxies(loaded, timings, { callTimeoutMs = 2000 } = {}) {
  const g = {};
  for (const [m, { classes, copies }] of Object.entries(loaded)) {
    if (!copies.length) throw new Error(`module ${m} has no copies`);
    let next = 0;
    for (const cls of classes) {
      const proxy = {};
      for (const method of methodNames(copies[0][cls])) {
        proxy[method] = (...args) => {
          const target = copies[next++ % copies.length][cls];
          const t0 = performance.now();
          const call = Promise.resolve().then(() => target[method](...args));
          return withTimeout(call, callTimeoutMs, `${cls}.${method}`)
            .catch((e) => {
              const err = e instanceof Error ? e : new Error(String(e));
              err.mitosisModule ??= m;
              throw err;
            })
            .finally(() => {
              (timings[m] ||= []).push(performance.now() - t0);
            });
        };
      }
      g[cls] = proxy;
    }
  }
  return g;
}

module.exports = { makeProxies, methodNames };
