"use strict";
// Seeded order generator for the Flashcart workload.

const COUNTRIES = ["IN", "US", "GB", "DE", "FR", "JP", "BR", "CA", "AU", "SG", "AE", "NL", "ES", "IT", "MX", "ZA", "KR", "RU", "NG", "VN"];
const RISKY_COUNTRIES = ["RU", "NG", "VN", "BR", "MX"];
const SKUS = 1000;
const RISKY_SHARE = 0.08;

/** mulberry32: deterministic PRNG in [0, 1). */
function makeRng(seed) {
  let a = seed >>> 0;
  return function rng() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const int = (rng, lo, hi) => lo + Math.floor(rng() * (hi - lo + 1));
const pick = (rng, arr) => arr[Math.floor(rng() * arr.length)];
const sku = (i) => `SKU-${String(i).padStart(4, "0")}`;

function makeOrder(rng, id) {
  const risky = rng() < RISKY_SHARE;
  const nLines = int(rng, 1, 5);
  const lines = [];
  for (let i = 0; i < nLines; i++) lines.push({ sku: sku(int(rng, 0, SKUS - 1)), qty: rng() < 0.08 ? int(rng, 10, 14) : int(rng, 1, 3) });
  const t = rng();
  return {
    id,
    lines,
    tier: t < 0.6 ? "basic" : t < 0.88 ? "silver" : "gold",
    country: risky ? pick(rng, RISKY_COUNTRIES) : pick(rng, COUNTRIES),
    zone: pick(rng, ["A", "A", "B", "C"]),
    grams: int(rng, 100, 8000),
    accountAgeDays: risky ? int(rng, 0, 6) : int(rng, 7, 3000),
    velocity: risky ? int(rng, 9, 20) : int(rng, 0, 8),
  };
}

module.exports = { makeRng, makeOrder, COUNTRIES };
