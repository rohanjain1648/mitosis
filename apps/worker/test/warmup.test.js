const test = require("node:test");
const assert = require("node:assert/strict");
const { fakeModule } = require("../src/fakes");
const { warmAndDigest } = require("../src/grafts");

const dead = () => {
  const gone = () => Promise.reject(new Error("connection refused"));
  return { FraudScorer: { score: gone, model_card: gone, whoami: gone } };
};
const entry = (copies) => ({ classes: ["FraudScorer"], copies, embedded: copies.map(() => false) });

test("warm-up skips a remote copy whose replica is dead and digests from the live ones", async () => {
  const healthy = await warmAndDigest({ fraud: entry([fakeModule("fraud")]) });
  const withDead = await warmAndDigest({ fraud: entry([fakeModule("fraud"), dead(), fakeModule("fraud")]) });
  assert.equal(withDead.fraud, healthy.fraud);
});

test("warm-up still fails when every copy of a module is dead", async () => {
  await assert.rejects(warmAndDigest({ fraud: entry([dead(), dead()]) }), /fraud/);
});
