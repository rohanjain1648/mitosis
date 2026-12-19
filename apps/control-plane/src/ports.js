"use strict";
// Port allocation inside a module's fixed range.
const net = require("node:net");

function isPortFree(port, host = "127.0.0.1") {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once("error", () => resolve(false));
    srv.once("listening", () => srv.close(() => resolve(true)));
    srv.listen(port, host);
  });
}

async function allocatePort(base, count, isFree = isPortFree, taken = new Set()) {
  for (let p = base; p < base + count; p++) {
    if (taken.has(p)) continue;
    if (await isFree(p)) return p;
  }
  throw new RangeError(`no free port in ${base}..${base + count - 1}`);
}

module.exports = { allocatePort, isPortFree };
