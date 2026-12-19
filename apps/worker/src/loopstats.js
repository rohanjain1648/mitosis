"use strict";
// Event-loop delay p99 plus CPU and RSS, sampled for the stats message.
const { monitorEventLoopDelay } = require("node:perf_hooks");

function startLoopStats(send, intervalMs) {
  const h = monitorEventLoopDelay({ resolution: 10 });
  h.enable();
  const timer = setInterval(() => {
    const p99 = h.count > 0 ? h.percentile(99) / 1e6 : 0;
    h.reset();
    const cpu = process.cpuUsage();
    send({ type: "stats", loopP99Ms: p99, cpuUserUs: cpu.user, cpuSystemUs: cpu.system, rssBytes: process.memoryUsage().rss });
  }, intervalMs);
  timer.unref();
  return () => { clearInterval(timer); h.disable(); };
}

module.exports = { startLoopStats };
