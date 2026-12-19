import { test } from "node:test";
import assert from "node:assert/strict";
import { parseInstallCommand } from "../vendor-graft.mjs";

test("parseInstallCommand reads registry, package and version", () => {
  assert.deepEqual(parseInstallCommand("npm install --registry https://grft.dev/abc__free @graft/npm-x@1.0.0"), {
    registry: "https://grft.dev/abc__free",
    pkg: "@graft/npm-x",
    version: "1.0.0",
  });
});

test("parseInstallCommand handles the real Maven-style package names and surrounding whitespace", () => {
  assert.deepEqual(
    parseInstallCommand(
      "  npm install --registry https://grft.dev/297f9024-8a36-4b27-b201-d8429193cb66__free @graft/maven-groupid_dev-mitosis-spike_artifactid_spike-pricing@1.0.0\n",
    ),
    {
      registry: "https://grft.dev/297f9024-8a36-4b27-b201-d8429193cb66__free",
      pkg: "@graft/maven-groupid_dev-mitosis-spike_artifactid_spike-pricing",
      version: "1.0.0",
    },
  );
});

test("parseInstallCommand rejects text that is not an npm install command", () => {
  assert.throws(() => parseInstallCommand("pip install graft-x==1.0.0"), /not an npm install command/);
});
