"use strict";
// Boots the gg-hosted control plane once per test file; tests talk to it only through MCP tools.
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const ROOT = path.resolve(__dirname, "..", "..", "..", "..");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function bootCP() {
  const { startControlPlane } = await import(pathToFileURL(path.join(ROOT, "scripts", "start-cp.mjs")).href);
  return startControlPlane();
}

async function until(fn, { timeoutMs, everyMs = 500, what = "condition" }) {
  const deadline = Date.now() + timeoutMs;
  let last;
  for (;;) {
    last = await fn();
    if (last) return last;
    if (Date.now() > deadline) throw new Error(`timed out after ${timeoutMs} ms waiting for ${what}`);
    await sleep(everyMs);
  }
}

module.exports = { bootCP, until, sleep, ROOT };
