package spike;

public class PricingEngine {
    public static double quote(String sku, int qty, String tier) {
        int base = Math.abs(sku.hashCode() % 9000) + 1000; // 10.00 .. 99.99
        double unit = base / 100.0;
        double discount = switch (tier) {
            case "gold" -> 0.15;
            case "silver" -> 0.07;
            default -> 0.0;
        };
        double total = unit * qty * (1.0 - discount);
        return Math.round(total * 100.0) / 100.0;
    }

    public static String whoami() {
        return String.valueOf(ProcessHandle.current().pid());
    }
}
