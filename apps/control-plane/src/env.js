"use strict";
// Loads <root>/.env with Node's built-in loader. Keys stay in process.env only.
const fs = require("node:fs");
const path = require("node:path");

function loadEnv(root) {
  const file = path.join(root, ".env");
  if (!fs.existsSync(file)) return false;
  process.loadEnvFile(file);
  return true;
}

const SECRET_VARS = ["GROQ_API_KEY", "OPENAI_API_KEY"];

// Replaces every configured key value in a string with ***.
function redact(text) {
  let s = String(text);
  for (const k of SECRET_VARS) {
    const v = process.env[k];
    if (v && v.length >= 6) s = s.split(v).join("***");
  }
  return s;
}

module.exports = { loadEnv, redact, SECRET_VARS };
