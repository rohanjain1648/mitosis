"use strict";
// FlashCart checkout flow. It reaches every module only through the Graft proxies in `g`.
const FRAUD_THRESHOLD = 60;
const REVIEW_SCORE = 0.8;

async function placeOrder(order, g) {
  const [lineTotals, shipping] = await Promise.all([
    Promise.all(order.lines.map((l) => g.PricingEngine.quote(l.sku, l.qty, order.tier))),
    g.PricingEngine.shippingCost(order.zone, order.grams),
  ]);
  const amount = Math.round((lineTotals.reduce((a, b) => a + Number(b), 0) + Number(shipping)) * 100) / 100;
  const items = order.lines.reduce((n, l) => n + l.qty, 0);
  const [score] = await Promise.all([
    amount > FRAUD_THRESHOLD ? g.FraudScorer.score(amount, items, order.country, order.accountAgeDays, order.velocity) : 0,
    order.id % 2 === 0 ? g.Recommender.suggest(order.lines[0].sku, 4) : null,
  ]);
  return { decision: Number(score) > REVIEW_SCORE ? "review" : "approved", amount };
}

module.exports = { placeOrder, FRAUD_THRESHOLD, REVIEW_SCORE };
