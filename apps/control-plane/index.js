"use strict";
// Entry point gg loads (--modules apps/control-plane/package.json). It exposes only the Mitosis facade;
// loading it boots the control plane unless MITOSIS_BOOT=0 (used when generating the facade Graft).
const { Mitosis } = require("./src/facade");

if (process.env.MITOSIS_BOOT !== "0") {
  require("./main").boot().catch((e) => {
    try {
      const fs = require("node:fs");
      const path = require("node:path");
      const file = path.join(__dirname, "..", "..", "run", "logs", "control-plane.log");
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.appendFileSync(file, `${new Date().toISOString()} boot failed: ${require("./src/env").redact(e && e.stack || e)}\n`);
    } catch {}
  });
}

module.exports = { Mitosis };
