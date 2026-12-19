package flashcart;

public class PricingSelfCheck {
    private static int failures = 0;

    private static void check(boolean ok, String what) {
        if (!ok) {
            failures++;
            System.out.println("FAIL: " + what);
        }
    }

    public static void main(String[] args) {
        // Determinism
        check(PricingEngine.quote("SKU-0042", 3, "gold") == PricingEngine.quote("SKU-0042", 3, "gold"), "quote is deterministic");
        check(PricingEngine.shippingCost("B", 1200) == PricingEngine.shippingCost("B", 1200), "shipping is deterministic");

        // Tier ordering for the same SKU and quantity
        for (String sku : new String[] {"SKU-0001", "SKU-0042", "SKU-0777", "SKU-0999"}) {
            for (int qty : new int[] {1, 4, 10, 25}) {
                double gold = PricingEngine.quote(sku, qty, "gold");
                double silver = PricingEngine.quote(sku, qty, "silver");
                double basic = PricingEngine.quote(sku, qty, "basic");
                check(gold < silver && silver < basic, "gold < silver < basic for " + sku + " x" + qty + ": " + gold + " " + silver + " " + basic);
            }
        }

        // Base price range: 5.00 .. 200.00 per unit (basic, qty 1)
        for (int i = 0; i < 1000; i++) {
            double p = PricingEngine.quote(String.format("SKU-%04d", i), 1, "basic");
            check(p >= 5.0 && p <= 200.0, "base price in range: " + p);
        }

        // Exact discount rules: silver 5%, gold 12%, qty >= 10 a further 3%
        double base = PricingEngine.quote("SKU-0042", 1, "basic");
        check(Math.abs(PricingEngine.quote("SKU-0042", 1, "silver") - Math.round(base * 0.95 * 100) / 100.0) < 0.011, "silver is 5% off");
        check(Math.abs(PricingEngine.quote("SKU-0042", 1, "gold") - Math.round(base * 0.88 * 100) / 100.0) < 0.011, "gold is 12% off");
        check(Math.abs(PricingEngine.quote("SKU-0042", 10, "basic") - Math.round(base * 10 * 0.97 * 100) / 100.0) < 0.011, "qty 10 takes 3% off");

        // Shipping grows with grams and follows zone multipliers
        check(PricingEngine.shippingCost("A", 500) < PricingEngine.shippingCost("A", 5000), "shipping increases with grams");
        check(Math.abs(PricingEngine.shippingCost("A", 1000) - 6.99) < 0.001, "zone A 1000 g = 6.99");
        check(Math.abs(PricingEngine.shippingCost("C", 1000) - Math.round(2.1 * 6.99 * 100) / 100.0) < 0.001, "zone C multiplier 2.1");

        // whoami is the process id
        check(PricingEngine.whoami().equals(String.valueOf(ProcessHandle.current().pid())), "whoami is the pid");

        // Cost budget: mean over 20,000 calls after 5,000 warm-up calls, 5..200 us
        String[] skus = new String[512];
        for (int i = 0; i < skus.length; i++) skus[i] = String.format("SKU-%04d", i);
        String[] tiers = {"basic", "silver", "gold"};
        double sink = 0;
        for (int i = 0; i < 5000; i++) sink += PricingEngine.quote(skus[i % skus.length], 1 + i % 12, tiers[i % 3]);
        long t0 = System.nanoTime();
        for (int i = 0; i < 20000; i++) sink += PricingEngine.quote(skus[i % skus.length], 1 + i % 12, tiers[i % 3]);
        double meanUs = (System.nanoTime() - t0) / 1000.0 / 20000;
        System.out.printf("[pricing] mean quote cost: %.2f us (sink %.0f)%n", meanUs, sink);
        check(meanUs >= 5 && meanUs <= 200, "mean quote cost in 5..200 us: " + meanUs);

        if (failures > 0) {
            System.out.println(failures + " check(s) failed");
            System.exit(1);
        }
        System.out.println("PRICING SELF-CHECK OK");
    }
}
