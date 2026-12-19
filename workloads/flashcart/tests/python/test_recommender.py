import time
import unittest

import _paths  # noqa: F401
from recommender import Recommender


class RecommenderTest(unittest.TestCase):
    def test_suggest_count_and_excludes_input(self):
        out = Recommender.suggest("SKU-0007", 4).split(",")
        self.assertEqual(len(out), 4)
        self.assertNotIn("SKU-0007", out)
        self.assertEqual(len(set(out)), 4)

    def test_suggest_deterministic(self):
        self.assertEqual(Recommender.suggest("SKU-0123", 4), Recommender.suggest("SKU-0123", 4))

    def test_suggest_unknown_sku_still_answers(self):
        out = Recommender.suggest("NOT-A-SKU", 3).split(",")
        self.assertEqual(len(out), 3)

    def test_suggest_cost(self):
        skus = [f"SKU-{i:04d}" for i in range(500)]
        t0 = time.perf_counter()
        for s in skus:
            Recommender.suggest(s, 4)
        mean_ms = (time.perf_counter() - t0) * 1000 / len(skus)
        print(f"\n[recommend] mean suggest cost: {mean_ms:.3f} ms/call")
        self.assertGreaterEqual(mean_ms, 0.1)
        self.assertLessEqual(mean_ms, 1.5)


if __name__ == "__main__":
    unittest.main()
