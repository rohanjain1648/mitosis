import json
import random
import time
import unittest

import _paths  # noqa: F401  (puts the receiver directories on sys.path)
from fraud_scorer import FraudScorer

COUNTRIES = ["IN", "US", "GB", "DE", "BR", "NG", "FR", "JP", "RU", "VN"]


def _profile(rng, risky):
    if risky:
        return (rng.uniform(901, 5000), rng.randint(1, 15), rng.choice(COUNTRIES), rng.randint(0, 6), rng.randint(9, 20))
    return (rng.uniform(5, 300), rng.randint(1, 4), rng.choice(["IN", "US", "GB", "DE"]), rng.randint(200, 3000), rng.randint(0, 2))


class FraudScorerTest(unittest.TestCase):
    def test_score_deterministic(self):
        a = FraudScorer.score(250.5, 3, "IN", 12, 4)
        b = FraudScorer.score(250.5, 3, "IN", 12, 4)
        self.assertEqual(a, b)

    def test_score_range(self):
        rng = random.Random(42)
        for _ in range(1000):
            s = FraudScorer.score(rng.uniform(0, 6000), rng.randint(1, 20), rng.choice(COUNTRIES), rng.randint(0, 4000), rng.randint(0, 25))
            self.assertTrue(0.0 <= s <= 1.0, s)

    def test_risky_scores_higher(self):
        rng = random.Random(7)
        risky = [FraudScorer.score(*_profile(rng, True)) for _ in range(200)]
        safe = [FraudScorer.score(*_profile(rng, False)) for _ in range(200)]
        self.assertGreater(sum(risky) / 200, sum(safe) / 200)

    def test_cost_budget(self):
        rng = random.Random(3)
        inputs = [_profile(rng, rng.random() < 0.1) for _ in range(500)]
        t0 = time.perf_counter()
        for args in inputs:
            FraudScorer.score(*args)
        mean_ms = (time.perf_counter() - t0) * 1000 / len(inputs)
        print(f"\n[fraud] mean score cost: {mean_ms:.3f} ms/call")
        self.assertGreaterEqual(mean_ms, 1.0)
        self.assertLessEqual(mean_ms, 5.0)

    def test_model_card(self):
        card = json.loads(FraudScorer.model_card())
        self.assertEqual(card["depth"], 6)
        self.assertEqual(card["seed"], 1337)
        self.assertIn("trees", card)
        self.assertIn("version", card)

    def test_whoami_is_pid(self):
        import os
        self.assertEqual(FraudScorer.whoami(), str(os.getpid()))


if __name__ == "__main__":
    unittest.main()
