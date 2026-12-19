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

const cursors = new WeakMap();

function makeProxies(loaded, timings, { callTimeoutMs = 2000 } = {}) {
  const g = {};
  for (const [m, entry] of Object.entries(loaded)) {
    const { classes, copies, embedded = [] } = entry;
    if (!copies.length) throw new Error(`module ${m} has no copies`);
    // The cursor lives on the loaded entry: the worker builds proxies per order, and a per-call-set
    // counter would send every order's first call to copy 0.
    const rr = (cursors.get(entry) ?? cursors.set(entry, { next: 0 }).get(entry));
    for (const cls of classes) {
      const proxy = {};
      for (const method of methodNames(copies[0][cls])) {
        proxy[method] = (...args) => {
          const i = rr.next++ % copies.length;
          const target = copies[i][cls];
          // Embedded Graft calls run synchronously on this thread: their cost is the synchronous part,
          // measured when the call actually runs (not while queued behind others). Remote calls are
          // timed until they settle.
          let t0 = performance.now();
          let syncMs = null;
          const call = Promise.resolve().then(() => {
            t0 = performance.now();
            const r = target[method](...args);
            if (embedded[i]) syncMs = performance.now() - t0;
            return r;
          });
          return withTimeout(call, callTimeoutMs, `${cls}.${method}`)
            .catch((e) => {
              const err = e instanceof Error ? e : new Error(String(e));
              err.mitosisModule ??= m;
              throw err;
            })
            .finally(() => {
              (timings[m] ||= []).push(syncMs ?? performance.now() - t0);
            });
        };
      }
      g[cls] = proxy;
    }
  }
  return g;
}

module.exports = { makeProxies, methodNames };
