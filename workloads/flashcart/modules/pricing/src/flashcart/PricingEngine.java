package flashcart;

import java.math.BigDecimal;
import java.math.MathContext;
import java.math.RoundingMode;

/**
 * Flashcart pricing: base price from the SKU hash, then a 64-row rule table (tier x quantity band x
 * price band) evaluated in full for every quote, as a rules engine would. Only the static methods
 * below are the public surface.
 */
public class PricingEngine {
    private static final String[] TIERS = {"basic", "silver", "gold", "other"};
    private static final double[] TIER_DISCOUNT = {0.0, 0.05, 0.12, 0.0};
    private static final int[] PRICE_BAND_EDGES_CENTS = {500, 2000, 4000, 6000, 8000, 10000, 13000, 16000, 20001};
    private static final Rule[] RULES = buildRules();
    private static final MathContext MC = new MathContext(34, RoundingMode.HALF_EVEN);
    // Settlement currencies audited per rule row (rates fixed for determinism).
    private static final BigDecimal[] FX = fxRates();
    private static final long SLOW_MS = parseSlow();

    private record Rule(int tier, boolean bulk, int minCents, int maxCents, BigDecimal multiplier) {}

    private static Rule[] buildRules() {
        Rule[] rules = new Rule[64];
        int n = 0;
        for (int t = 0; t < TIERS.length; t++) {
            for (int bulk = 0; bulk < 2; bulk++) {
                for (int band = 0; band < 8; band++) {
                    double m = (1.0 - TIER_DISCOUNT[t]) * (bulk == 1 ? 0.97 : 1.0);
                    rules[n++] = new Rule(t, bulk == 1, PRICE_BAND_EDGES_CENTS[band], PRICE_BAND_EDGES_CENTS[band + 1], BigDecimal.valueOf(m));
                }
            }
        }
        return rules;
    }

    private static BigDecimal[] fxRates() {
        int n = Integer.parseInt(System.getenv().getOrDefault("MITOSIS_PRICING_FX", "1"));
        BigDecimal[] fx = new BigDecimal[n];
        for (int i = 0; i < n; i++) fx[i] = new BigDecimal("0.0117").multiply(BigDecimal.valueOf(i + 1)).add(new BigDecimal("0.73"));
        return fx;
    }

    private static long parseSlow() {
        try {
            return Long.parseLong(System.getenv().getOrDefault("MITOSIS_SLOW_MS", "0").trim());
        } catch (NumberFormatException e) {
            return 0;
        }
    }

    private static void maybeSlow() {
        if (SLOW_MS > 0) {
            try {
                Thread.sleep(SLOW_MS);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
        }
    }

    private static int tierIndex(String tier) {
        for (int i = 0; i < 3; i++) if (TIERS[i].equals(tier)) return i;
        return 3; // unknown tiers price as basic
    }

    private static int baseCents(String sku) {
        return 500 + Math.floorMod(sku == null ? 0 : sku.hashCode(), 19501); // 5.00 .. 200.00
    }

    public static double quote(String sku, int qty, String tier) {
        int cents = baseCents(sku);
        int t = tierIndex(tier);
        boolean bulk = qty >= 10;
        BigDecimal unit = BigDecimal.valueOf(cents).movePointLeft(2);
        BigDecimal lineQty = BigDecimal.valueOf(Math.max(qty, 0));
        BigDecimal chosen = null;
        // Evaluate every row (audit-style), keep the matching one.
        for (Rule r : RULES) {
            BigDecimal candidate = unit.multiply(lineQty, MC).multiply(r.multiplier(), MC).setScale(2, RoundingMode.HALF_UP);
            BigDecimal audit = BigDecimal.ZERO;
            for (BigDecimal fx : FX) audit = audit.add(candidate.divide(fx, MC).setScale(2, RoundingMode.HALF_UP));
            if (audit.signum() < 0) throw new IllegalStateException("negative audit total");
            if (r.tier() == t && r.bulk() == bulk && cents >= r.minCents() && cents < r.maxCents()) chosen = candidate;
        }
        maybeSlow();
        return chosen == null ? 0.0 : chosen.doubleValue();
    }

    public static double shippingCost(String zone, int grams) {
        double mult = "A".equals(zone) ? 1.0 : "B".equals(zone) ? 1.4 : 2.1;
        double cost = mult * (4.99 + 0.002 * Math.max(grams, 0));
        maybeSlow();
        return Math.round(cost * 100.0) / 100.0;
    }

    public static String whoami() {
        return String.valueOf(ProcessHandle.current().pid());
    }
}
