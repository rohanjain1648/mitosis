// Integration check for `npm run grafts` (Task 10). Run after the vendoring step.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const manifest = JSON.parse(readFileSync(path.join(ROOT, "workloads", "flashcart", "workload.json"), "utf8"));
const requireWorker = createRequire(path.join(ROOT, "apps", "worker", "package.json"));

const EXPECTED_METHODS = {
  FraudScorer: ["model_card", "score", "whoami"],
  Recommender: ["suggest", "whoami"],
  PricingEngine: ["quote", "shippingCost", "whoami"],
};

test("every module records its graft package and a committed tarball", () => {
  for (const [m, def] of Object.entries(manifest.modules)) {
    assert.match(def.graft, /^@graft\//, `${m}.graft`);
    assert.ok(existsSync(path.join(ROOT, def.tarball)), `${m}.tarball exists: ${def.tarball}`);
  }
});

test("the worker can require every copy @mitosis-graft/<module>-<0..5>", () => {
  for (const [m, def] of Object.entries(manifest.modules)) {
    for (let i = 0; i < 6; i++) {
      const g = requireWorker(`@mitosis-graft/${m}-${i}`);
      assert.equal(typeof g.GraftConfig, "function", `${m}-${i} GraftConfig`);
      for (const cls of def.classes) assert.equal(typeof g[cls], "function", `${m}-${i} exports ${cls}`);
    }
  }
});

test("@mitosis-graft/fraud-0 exports FraudScorer and GraftConfig", () => {
  const g = requireWorker("@mitosis-graft/fraud-0");
  assert.equal(typeof g.FraudScorer.score, "function");
  assert.equal(typeof g.GraftConfig.setConfig, "function");
});

test("copies are distinct module objects (each can take its own graftName)", () => {
  const a = requireWorker("@mitosis-graft/fraud-0");
  const b = requireWorker("@mitosis-graft/fraud-1");
  assert.notEqual(a.GraftConfig, b.GraftConfig);
});

test("each surface.json lists exactly the manifest classes and only the planned methods", () => {
  for (const [m, def] of Object.entries(manifest.modules)) {
    const surface = JSON.parse(readFileSync(path.join(ROOT, "vendor", "grafts", `${m}.surface.json`), "utf8"));
    assert.deepEqual(Object.keys(surface.classes).sort(), [...def.classes].sort(), `${m} classes`);
    for (const cls of def.classes) {
      const names = surface.classes[cls].staticMethods.map((x) => x.name).sort();
      assert.deepEqual(names, EXPECTED_METHODS[cls], `${m}.${cls} static methods`);
      assert.deepEqual(surface.classes[cls].instanceMethods, [], `${m}.${cls} has no instance methods`);
    }
  }
});
