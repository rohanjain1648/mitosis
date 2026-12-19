"use strict";
// Load scenarios: rate as a function of time since the scenario started.

/** def: {kind:"constant", rate} | {kind:"ramp", from: number|"current", to, rampS}; tS seconds since start. */
function rateAt(def, tS, startRate) {
  if (def.kind === "constant") return def.rate;
  if (def.kind === "ramp") {
    const from = def.from === "current" ? startRate : def.from;
    if (!(def.rampS > 0) || tS >= def.rampS) return def.to;
    return from + (def.to - from) * (Math.max(tS, 0) / def.rampS);
  }
  return startRate; // fault scenarios don't change the rate
}

module.exports = { rateAt };
