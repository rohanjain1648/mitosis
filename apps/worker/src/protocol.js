"use strict";
// IPC message types between the control plane and a checkout worker.
// The init message carries grafts as { [module]: { copyName, config }[] } (ledger pre-flight ruling).
module.exports = Object.freeze({
  INIT: "init",
  ORDER: "order",
  DRAIN: "drain",
  READY: "ready",
  RESULT: "result",
  STATS: "stats",
  DRAINED: "drained",
  FATAL: "fatal",
  CALIBRATE: "calibrate",
  CALIBRATION: "calibration",
  STATS_INTERVAL_MS: 500,
});
