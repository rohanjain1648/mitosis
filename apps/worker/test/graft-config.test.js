const test = require("node:test");
const assert = require("node:assert/strict");
const { buildGraftConfig, parseGraftConfig } = require("../src/graft-config");

test("embedded config string", () => {
  assert.equal(
    buildGraftConfig({ graftName: "fraud-0", runtime: "python", mode: "embedded", modulesPath: "C:\\x\\fraud" }),
    "name=fraud-0;host=inMemory;runtime=python;modules=C:\\x\\fraud;stateless=true",
  );
});

test("remote config string", () => {
  assert.equal(
    buildGraftConfig({ graftName: "pricing-2", runtime: "jvm", mode: "remote", host: "127.0.0.1:7143" }),
    "name=pricing-2;host=ws://127.0.0.1:7143/ws;runtime=jvm;stateless=true",
  );
});

test("spaced path round-trips (Review Focus 1)", () => {
  const p = "D:\\downloads\\graft hacks\\workloads\\flashcart\\modules\\fraud";
  const cfg = parseGraftConfig(buildGraftConfig({ graftName: "fraud-0", runtime: "python", mode: "embedded", modulesPath: p }));
  assert.equal(cfg.modules, p);
  assert.equal(cfg.name, "fraud-0");
  assert.equal(cfg.host, "inMemory");
});

test("parseGraftConfig tolerates spaces around separators", () => {
  assert.deepEqual(parseGraftConfig("name=a; host=ws://h/ws ;stateless=true"), { name: "a", host: "ws://h/ws", stateless: "true" });
});

test("buildGraftConfig rejects bad input", () => {
  assert.throws(() => buildGraftConfig({ graftName: "x", runtime: "python", mode: "embedded" }), /modulesPath/);
  assert.throws(() => buildGraftConfig({ graftName: "x", runtime: "python", mode: "remote" }), /host/);
  assert.throws(() => buildGraftConfig({ graftName: "x", runtime: "python", mode: "teleport", host: "h" }), /mode/);
  assert.throws(() => buildGraftConfig({ graftName: "x;y", runtime: "python", mode: "remote", host: "h" }), /;/);
});
