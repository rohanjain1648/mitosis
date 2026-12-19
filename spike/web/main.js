import { GraftConfig, SpikeCP } from "@graft/npm-spike-cp";

GraftConfig.host = `ws://${location.hostname}:7920/ws`;
GraftConfig.stateless = true;

const ticksEl = document.getElementById("ticks");
const statusEl = document.getElementById("status");
let inFlight = false;

setInterval(async () => {
  if (inFlight) return;
  inFlight = true;
  try {
    ticksEl.textContent = String(await SpikeCP.ticks());
    statusEl.textContent = "ok";
  } catch (e) {
    statusEl.textContent = "error: " + (e?.message || e);
  } finally {
    inFlight = false;
  }
}, 100);
