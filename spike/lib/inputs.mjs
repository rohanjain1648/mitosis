// Fixed inputs shared by the remote and in-memory checks (parity), plus a tiny stats helper.
const countries = ["IN", "US", "GB", "DE", "BR", "NG", "FR", "JP"];
const tiers = ["gold", "silver", "standard"];

export const fraudInputs = Array.from({ length: 50 }, (_, i) => [
  10 + i * 37.25, // amount
  1 + (i % 12), // items
  countries[i % countries.length],
  (i * 29) % 900, // account_age_days
  i % 15, // velocity
]);

export const pricingInputs = Array.from({ length: 50 }, (_, i) => [`SKU-${String(i * 7).padStart(4, "0")}`, 1 + (i % 9), tiers[i % tiers.length]]);

export function stats(ms) {
  const s = [...ms].sort((a, b) => a - b);
  const q = (p) => s[Math.min(s.length - 1, Math.floor(p * s.length))];
  return { n: s.length, p50: +q(0.5).toFixed(3), p99: +q(0.99).toFixed(3), max: +s[s.length - 1].toFixed(3) };
}
