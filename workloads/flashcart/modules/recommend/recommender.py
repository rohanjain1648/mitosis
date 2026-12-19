"""Flashcart recommender: a seeded co-purchase table with a two-hop scoring pass.

Only Recommender's static methods are public.
"""
import os
import random
import time
import zlib

_SKUS = 1000
_NEIGHBOURS = 24
_SEED = 2024
_SLOW_S = int(os.environ.get("MITOSIS_SLOW_MS", "0")) / 1000.0


def _sku(i):
    return f"SKU-{i:04d}"


def _build_table():
    rng = random.Random(_SEED)
    table = []
    for i in range(_SKUS):
        picks = {}
        while len(picks) < _NEIGHBOURS:
            j = rng.randrange(_SKUS)
            if j != i:
                picks[j] = round(rng.random(), 4)
        table.append(sorted(picks.items()))
    return table


_TABLE = _build_table()


def _index(sku):
    if sku.startswith("SKU-") and sku[4:].isdigit() and int(sku[4:]) < _SKUS:
        return int(sku[4:])
    return zlib.crc32(sku.encode("utf-8")) % _SKUS


class Recommender:
    @staticmethod
    def suggest(sku: str, count: int) -> str:
        origin = _index(sku)
        count = max(1, min(int(count), 20))
        scores = {}
        for j, w in _TABLE[origin]:
            scores[j] = scores.get(j, 0.0) + 2.0 * w
            for k, w2 in _TABLE[j]:
                scores[k] = scores.get(k, 0.0) + w * w2
        scores.pop(origin, None)
        best = sorted(scores.items(), key=lambda kv: (-kv[1], kv[0]))[:count]
        if _SLOW_S:
            time.sleep(_SLOW_S)
        return ",".join(_sku(j) for j, _ in best)

    @staticmethod
    def whoami() -> str:
        return str(os.getpid())
