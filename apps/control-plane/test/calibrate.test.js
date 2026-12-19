const test = require("node:test");
const assert = require("node:assert/strict");
const { calibrate } = require("../src/calibrate");

const spin = (ms) => { const end = process.hrtime.bigint() + BigInt(Math.round(ms * 1e6)); while (process.hrtime.bigint() < end); };

test("calibrate returns the median embedded call time per module", async () => {
  const loaded = {
    fraud: { classes: ["FraudScorer"], copies: [{ FraudScorer: { score: () => { spin(2); return 0.1; }, whoami: () => "1" } }] },
    recommend: { classes: ["Recommender"], copies: [{ Recommender: { suggest: async () => "SKU-0001", whoami: () => "1" } }] },
    pricing: { classes: ["PricingEngine"], copies: [{ PricingEngine: { quote: () => 9.99, shippingCost: () => 4.99, whoami: () => "1" } }] },
  };
  const cal = await calibrate(loaded, 21);
  assert.deepEqual(Object.keys(cal).sort(), ["fraud", "pricing", "recommend"]);
  assert.ok(cal.fraud >= 1.9 && cal.fraud < 4, String(cal.fraud));
  assert.ok(cal.pricing >= 0 && cal.pricing < 1, String(cal.pricing));
  assert.ok(cal.recommend >= 0 && cal.recommend < 1);
});
