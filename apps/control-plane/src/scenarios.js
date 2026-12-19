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

// Scenario rates are designed for a reference speed; this machine's calibration can be 2-3x slower or faster
// (thermal and power states). Scale rates down by referenceCost / calibratedCost so steady sits inside the
// policy's dead band and the flash sale overloads the monolith on any machine.
function loadScale(calibration, reference) {
  if (!reference || !calibration) return 1;
  let ref = 0;
  let cal = 0;
  for (const [m, r] of Object.entries(reference)) {
    if (!(calibration[m] > 0)) continue;
    ref += r;
    cal += calibration[m];
  }
  if (!(cal > 0)) return 1;
  return Math.min(1, Math.max(0.25, ref / cal)); // never above the design rates: pricing's in-process path caps them
}

const round10 = (x) => Math.max(10, Math.round(x / 10) * 10);

function scaleScenarios(scenarios, k) {
  const out = {};
  for (const [name, def] of Object.entries(scenarios || {})) {
    if (def.kind === "constant") out[name] = { ...def, rate: round10(def.rate * k) };
    else if (def.kind === "ramp") out[name] = { ...def, to: round10(def.to * k), ...(typeof def.from === "number" ? { from: round10(def.from * k) } : {}) };
    else out[name] = { ...def };
  }
  return out;
}

module.exports = { rateAt, loadScale, scaleScenarios };
