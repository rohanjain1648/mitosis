const test = require("node:test");
const assert = require("node:assert/strict");
const { placeOrder } = require("../../../workloads/flashcart/flow");

function spyG({ unit, score = 0.1 }) {
  const calls = { quote: 0, ship: 0, score: 0, suggest: 0 };
  return {
    calls,
    PricingEngine: {
      quote: async (sku, qty) => { calls.quote++; return unit * qty; },
      shippingCost: async () => { calls.ship++; return 5; },
    },
    FraudScorer: { score: async () => { calls.score++; return score; } },
    Recommender: { suggest: async (sku, n) => { calls.suggest++; assert.equal(n, 4); return "SKU-0001"; } },
  };
}
const order = (id, qty) => ({ id, lines: [{ sku: "SKU-0007", qty }], tier: "basic", country: "DE", zone: "A", grams: 500, accountAgeDays: 90, velocity: 1 });

test("placeOrder calls fraud only above the threshold", async () => {
  const low = spyG({ unit: 10 });
  const r1 = await placeOrder(order(1, 2), low); // 20 + 5 = 25
  assert.equal(low.calls.score, 0);
  assert.equal(r1.amount, 25);
  assert.equal(r1.decision, "approved");

  const high = spyG({ unit: 30 });
  const r2 = await placeOrder(order(3, 2), high); // 60 + 5 = 65
  assert.equal(high.calls.score, 1);
  assert.equal(r2.decision, "approved");
});

test("placeOrder sends risky orders to review", async () => {
  const g = spyG({ unit: 100, score: 0.93 });
  assert.equal((await placeOrder(order(5, 1), g)).decision, "review");
});

test("placeOrder asks for recommendations on even order ids only", async () => {
  const g = spyG({ unit: 1 });
  await placeOrder(order(2, 1), g);
  await placeOrder(order(3, 1), g);
  assert.equal(g.calls.suggest, 1);
  assert.equal(g.calls.quote, 2);
  assert.equal(g.calls.ship, 2);
});
