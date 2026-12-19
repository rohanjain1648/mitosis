"use strict";
// Builds and parses Graftcode config strings (verified shapes, spike R4/R5).

function buildGraftConfig({ graftName, runtime, mode, modulesPath, host }) {
  for (const [k, v] of Object.entries({ graftName, runtime, modulesPath, host })) {
    if (typeof v === "string" && v.includes(";")) throw new Error(`${k} must not contain ';'`);
  }
  if (!graftName || !runtime) throw new Error("graftName and runtime are required");
  if (mode === "embedded") {
    if (!modulesPath) throw new Error("embedded config needs modulesPath");
    return `name=${graftName};host=inMemory;runtime=${runtime};modules=${modulesPath};stateless=true`;
  }
  if (mode === "remote") {
    if (!host) throw new Error("remote config needs host");
    return `name=${graftName};host=ws://${host}/ws;runtime=${runtime};stateless=true`;
  }
  throw new Error(`unknown mode: ${mode}`);
}

function parseGraftConfig(s) {
  const out = {};
  for (const part of String(s).split(";")) {
    const i = part.indexOf("=");
    if (i < 0) continue;
    out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}

module.exports = { buildGraftConfig, parseGraftConfig };
