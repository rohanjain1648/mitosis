"use strict";
// In-process stand-ins for the three Grafts (MITOSIS_FAKE_GRAFTS=1): same class and method names.
function hash(s) {
  let h = 2166136261;
  for (const ch of String(s)) h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0;
  return h;
}
const sku = (i) => `SKU-${String(i % 1000).padStart(4, "0")}`;

const MODULES = {
  fraud: () => ({
    FraudScorer: {
      score: (amount, items, country, ageDays, velocity) => {
        const z = amount / 400 + items * 0.05 + velocity * 0.15 - ageDays / 60 + (hash(country) % 7) / 20 - 1.2;
        return 1 / (1 + Math.exp(-z));
      },
      model_card: () => "fake fraud model",
      whoami: () => String(process.pid),
    },
  }),
  recommend: () => ({
    Recommender: {
      suggest: (s, count) => Array.from({ length: count }, (_, k) => sku(hash(s) + k * 37 + 1)).join(","),
      whoami: () => String(process.pid),
    },
  }),
  pricing: () => ({
    PricingEngine: {
      quote: (s, qty, tier) => {
        const unit = (500 + (hash(s) % 19500)) / 100;
        const mult = (tier === "gold" ? 0.85 : tier === "silver" ? 0.93 : 1) * (qty >= 10 ? 0.9 : 1);
        return Math.round(unit * qty * mult * 100) / 100;
      },
      shippingCost: (zone, grams) => (zone === "A" ? 1 : zone === "B" ? 1.4 : 2.1) * (4.99 + 0.002 * grams),
      whoami: () => String(process.pid),
    },
  }),
};

function fakeModule(m) {
  const make = MODULES[m];
  if (!make) throw new Error(`no fake for module ${m}`);
  return make();
}

module.exports = { fakeModule };
