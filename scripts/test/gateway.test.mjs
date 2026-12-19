// startGateway must not report "ready" against something else already answering on its port.
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { startGateway, portInUse } from "../lib/gg.mjs";

test("startGateway refuses a port that is already in use instead of attaching to it", async () => {
  // An "orphan" that answers /status 200, like an old control plane left on :7000.
  const orphan = http.createServer((req, res) => { res.writeHead(200); res.end("ok"); });
  await new Promise((r) => orphan.listen(0, "127.0.0.1", r));
  const port = orphan.address().port;
  try {
    assert.equal(await portInUse(port), true);
    await assert.rejects(startGateway({ modulePath: "x", port, httpPort: port + 1, timeoutMs: 2000, logName: "test-busy" }), /in use/);
  } finally {
    await new Promise((r) => orphan.close(r));
  }
  assert.equal(await portInUse(port), false);
});
