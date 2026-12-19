"use strict";
// Graftcode MCP tools → LLM function definitions. Names and descriptions come from the gateway's tools/list;
// parameter schemas come from TOOL_SCHEMAS because gg types every parameter loosely (spike R7).

const AUTOPILOT_TOOLS = ["splitModule", "mergeModule", "scaleModule", "scaleWorkers"];
const ASK_TOOLS = [...AUTOPILOT_TOOLS, "pinModule", "unpinModule", "acceptAdvice", "describeSystem", "getDecisionLog"];
const MUTATING = new Set([...AUTOPILOT_TOOLS, "pinModule", "unpinModule", "acceptAdvice"]);

const LOCAL_DESCRIPTIONS = {
  splitModule: "Extract a module into its own gateway replicas.",
  mergeModule: "Merge an extracted module back into the worker (in-process).",
  scaleModule: "Change the replica count of an extracted module.",
  scaleWorkers: "Change the number of worker processes.",
  pinModule: "Pin a module's placement so the autopilot leaves it alone.",
  unpinModule: "Unpin a module.",
  acceptAdvice: "Apply a pending advice record and unpin its module.",
  describeSystem: "A short Markdown description of the live system.",
  getDecisionLog: "Recent decision records, newest first.",
};

const reason = { type: "string", description: "One sentence: why this change, in terms of the metrics." };

function toolSchemas(modules) {
  const module = { type: "string", enum: [...modules], description: "Module name." };
  const replicas = { type: "integer", minimum: 1, maximum: 6, description: "Replica count, 1..6." };
  const obj = (properties) => ({ type: "object", properties, required: Object.keys(properties), additionalProperties: false });
  return {
    splitModule: obj({ module, replicas, reason }),
    mergeModule: obj({ module, reason }),
    scaleModule: obj({ module, replicas, reason }),
    scaleWorkers: obj({ count: { type: "integer", minimum: 1, maximum: 8, description: "Worker processes, 1..8." }, reason }),
    pinModule: obj({ module, reason }),
    unpinModule: obj({ module }),
    acceptAdvice: obj({ adviceId: { type: "string", description: "The advice id from the snapshot or description." } }),
    describeSystem: obj({}),
    getDecisionLog: obj({ limit: { type: "integer", minimum: 1, maximum: 50, description: "How many records." } }),
  };
}
const TOOL_SCHEMAS = toolSchemas(["fraud", "pricing", "recommend"]);

const HOLD_TOOL = {
  name: "hold",
  description: "Make no placement change this time, and say why.",
  parameters: { type: "object", properties: { reason }, required: ["reason"], additionalProperties: false },
};

function sanitizeToolName(name) {
  return String(name).replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 64);
}

const baseName = (name) => String(name).split(/[./]/).pop();

// Strict mode (OpenAI Responses): every property required, no extra properties, recursively.
function normaliseStrict(schema) {
  if (!schema || typeof schema !== "object") return schema;
  const out = { ...schema };
  if (out.type === "object") {
    const props = out.properties || {};
    out.properties = Object.fromEntries(Object.entries(props).map(([k, v]) => [k, normaliseStrict(v)]));
    out.required = Object.keys(props);
    out.additionalProperties = false;
  }
  if (out.type === "array" && out.items) out.items = normaliseStrict(out.items);
  return out;
}

function mcpToolsToFunctions(tools, { allow, strict = false, schemas = TOOL_SCHEMAS }) {
  const defs = [];
  const nameMap = new Map();
  const seen = new Set();
  for (const tool of tools || []) {
    const base = baseName(tool.name);
    if (!allow.includes(base) || seen.has(base)) continue;
    seen.add(base);
    const name = sanitizeToolName(tool.name);
    const params = schemas[base] || { type: "object", properties: {}, required: [], additionalProperties: false };
    defs.push({ name, description: String(tool.description || LOCAL_DESCRIPTIONS[base] || base).slice(0, 1024), parameters: strict ? normaliseStrict(params) : params });
    nameMap.set(name, tool.name);
  }
  return { defs, nameMap };
}

// Local stand-ins when the gateway's tools/list is unreachable.
const localTools = (allow) => allow.map((n) => ({ name: `Mitosis.${n}`, description: LOCAL_DESCRIPTIONS[n] }));

// Minimal JSON-schema check for our own TOOL_SCHEMAS shapes. Returns an error string or null.
function validateArgs(args, schema) {
  if (!args || typeof args !== "object" || Array.isArray(args)) return "arguments must be a JSON object";
  const props = schema.properties || {};
  for (const k of schema.required || []) if (args[k] === undefined || args[k] === null) return `missing argument: ${k}`;
  for (const k of Object.keys(args)) if (!(k in props)) return `unknown argument: ${k}`;
  for (const [k, p] of Object.entries(props)) {
    const v = args[k];
    if (v === undefined) continue;
    if (p.type === "integer" && !Number.isInteger(v)) return `${k} must be an integer (got ${JSON.stringify(v)})`;
    if (p.type === "string" && typeof v !== "string") return `${k} must be a string`;
    if (p.enum && !p.enum.includes(v)) return `${k} must be one of ${p.enum.join(", ")} (got ${JSON.stringify(v)})`;
    if (p.minimum !== undefined && v < p.minimum) return `${k} must be ≥ ${p.minimum} (got ${v})`;
    if (p.maximum !== undefined && v > p.maximum) return `${k} must be ≤ ${p.maximum} (got ${v})`;
  }
  return null;
}

module.exports = { AUTOPILOT_TOOLS, ASK_TOOLS, MUTATING, TOOL_SCHEMAS, HOLD_TOOL, toolSchemas, sanitizeToolName, baseName, normaliseStrict, mcpToolsToFunctions, localTools, validateArgs };
