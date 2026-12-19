import os


class FraudScorer:
    @staticmethod
    def score(amount: float, items: int, country: str, account_age_days: int, velocity: int) -> float:
        risk = 0.0
        risk += min(amount / 1000.0, 1.0) * 0.4
        risk += min(items / 20.0, 1.0) * 0.1
        risk += 0.2 if country not in ("IN", "US", "GB", "DE") else 0.0
        risk += max(0.0, 1.0 - account_age_days / 365.0) * 0.2
        risk += min(velocity / 10.0, 1.0) * 0.1
        return round(risk, 6)

    @staticmethod
    def whoami() -> str:
        return str(os.getpid())
