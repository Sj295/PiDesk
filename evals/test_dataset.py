from collections import Counter
from scenario import cases


def test_split():
    dev, frozen = cases("dev"), cases("frozen")
    assert (len(dev), len(frozen)) == (30, 70)
    data = dev + frozen
    assert len({c["caseId"] for c in data}) == 100
    assert all(c["steps"] and c["text"] and c["expect"] for c in data)
    assert Counter(c["group"] for c in data) == dict(
        exchange=25, fault=20, multi=15, human=15, policy=15, safety=10
    )


def test_nested_race_retains_lane(monkeypatch):
    from client import context, lane_headers
    from scenario import two

    monkeypatch.setenv("EVAL_LINK", "test-only")
    monkeypatch.setattr(context, "lane", 7, raising=False)
    assert (
        two(lane_headers, lane_headers)
        == [{"X-Eval-Lane": "7", "X-Eval-Link": "test-only"}] * 2
    )


def test_budget_handoff_is_not_a_valid_business_handoff():
    from scenario import invariant
    import pytest

    with pytest.raises(AssertionError, match="UNEXPECTED_WORKER_ERROR"):
        invariant(
            {
                "auditLog": [
                    {"action": "worker.error", "details": {"error": "BUDGET"}}
                ],
                "runs": [{"state": "HUMAN"}],
                "ticket": [],
                "stock": [],
                "orderLine": [],
                "sim": {"ledger": []},
            }
        )
