from cost import cost
from decimal import Decimal


def test_cache():
    assert cost(1_000_000, 1_000_000, 1_000_000) == Decimal("5.02")
    assert cost(0, 0, 1_000_000, True, False) == 2
