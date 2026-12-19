"""Flashcart fraud scorer: a fixed, seeded forest of decision trees in pure Python.

Only FraudScorer's static methods are public; everything else is private (gg exposes public classes).
"""
import json
import math
import os
import random
import time

_DEPTH = 6
_SEED = 1337
_VERSION = "1.0.0"
_TREES = int(os.environ.get("MITOSIS_FRAUD_TREES", "2300"))
_SLOW_S = int(os.environ.get("MITOSIS_SLOW_MS", "0")) / 1000.0
_N_FEATURES = 8
_INTERNAL = 2 ** _DEPTH - 1  # 63 split nodes per tree
_LOW_RISK = {"IN": 0.1, "US": 0.1, "GB": 0.1, "DE": 0.1, "FR": 0.15, "JP": 0.15}
_HIGH_RISK = {"RU": 0.9, "NG": 0.9, "VN": 0.85}


def _build_forest():
    rng = random.Random(_SEED)
    feats, thresholds, leaves = [], [], []
    for _ in range(_TREES):
        feats.append([rng.randrange(_N_FEATURES) for _ in range(_INTERNAL)])
        thresholds.append([rng.random() for _ in range(_INTERNAL)])
        # Leaf value grows with the number of "riskier" (right) turns on its path, plus noise.
        row = []
        for leaf in range(2 ** _DEPTH):
            right_turns = bin(leaf).count("1")
            row.append(right_turns / _DEPTH - 0.5 + rng.uniform(-0.15, 0.15))
        leaves.append(row)
    return feats, thresholds, leaves


_FEATS, _THRESH, _LEAVES = _build_forest()


def _features(amount, items, country, account_age_days, velocity):
    items = max(1, int(items))
    amount = max(0.0, float(amount))
    f_amount = min(amount / 5000.0, 1.0)
    f_items = min(items / 20.0, 1.0)
    f_country = _HIGH_RISK.get(country, _LOW_RISK.get(country, 0.5))
    f_age = 1.0 - min(max(int(account_age_days), 0) / 365.0, 1.0)
    f_velocity = min(max(int(velocity), 0) / 20.0, 1.0)
    f_per_item = min(amount / items / 1000.0, 1.0)
    return (f_amount, f_items, f_country, f_age, f_velocity, f_per_item, f_amount * f_age, f_velocity * f_country)


class FraudScorer:
    @staticmethod
    def score(amount: float, items: int, country: str, account_age_days: int, velocity: int) -> float:
        x = _features(amount, items, country, account_age_days, velocity)
        total = 0.0
        for t in range(_TREES):
            feats = _FEATS[t]
            thr = _THRESH[t]
            node = 0
            for _ in range(_DEPTH):
                node = 2 * node + (2 if x[feats[node]] > thr[node] else 1)
            total += _LEAVES[t][node - _INTERNAL]
        if _SLOW_S:
            time.sleep(_SLOW_S)
        return round(1.0 / (1.0 + math.exp(-6.0 * total / _TREES)), 6)

    @staticmethod
    def model_card() -> str:
        return json.dumps({"trees": _TREES, "depth": _DEPTH, "seed": _SEED, "version": _VERSION})

    @staticmethod
    def whoami() -> str:
        return str(os.getpid())
