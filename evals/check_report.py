"""Audit a finished batch using only its trace, scenario set and optional charge ledger."""

import argparse
import hashlib
import json
from collections import Counter
from pathlib import Path
from scenario import cases


def verify(
    summary_path,
    split,
    *,
    ledger=None,
    expected_repeats=3,
    expected_groups=("base", "memory", "recovery", "full"),
):
    source = cases(split)
    dataset = hashlib.sha256(json.dumps(source, sort_keys=True).encode()).hexdigest()[
        :12
    ]
    summaries = json.loads(summary_path.read_text())
    rows = [
        json.loads(line)
        for line in summary_path.with_suffix(".jsonl").read_text().splitlines()
    ]
    expected = Counter(
        (g, c["caseId"], i + 1)
        for g in expected_groups
        for c in source
        for i in range(expected_repeats)
    )
    observed = Counter((r["group"], r["caseId"], r["repeat"]) for r in rows)
    assert expected == observed, (
        f"missing {list((expected - observed).items())[:5]}, surplus {list((observed - expected).items())[:5]}"
    )
    assert len(summaries) == len(expected_groups)
    assert all(r["dataset"] == dataset for r in rows)
    results = {}
    for g in expected_groups:
        report = next(r for r in summaries if r["name"].endswith("/ " + g))
        batch = [r for r in rows if r["group"] == g]
        assert report["executed"] == report["planned"] == len(batch)
        assert report["passed"] == sum(bool(r["success"]) for r in batch)
        assert report["skipped"] == 0
        assert all(r["model"] == report["model"] for r in batch)
        results[g] = dict(
            passed=report["passed"],
            executed=len(batch),
            failures=dict(Counter(r["caseId"] for r in batch if not r["success"])),
            modelCalls=sum(r["modelCalls"] for r in batch),
            runsWithInference=sum(r["modelCalls"] > 0 for r in batch),
        )
    for row in rows:
        if "byRequest" not in row:
            continue
        assert all(call["model"] == row["model"] for call in row["byRequest"])
        assert row["modelCalls"] == len(row["byRequest"])
        for field in ("input", "cache", "output"):
            assert row[field] == sum(call.get(field, 0) for call in row["byRequest"])
    print(
        json.dumps(
            {"dataset": dataset, "rows": len(rows), "groups": results},
            ensure_ascii=False,
            indent=2,
        )
    )
    if ledger:
        ops = [json.loads(line) for line in ledger.read_text().splitlines()]
        charges = [r for r in ops if r["stage"] == "result"]
        holds = [r for r in ops if r["stage"] == "reserve"]
        assert Counter(r["id"] for r in charges) == Counter(r["id"] for r in holds)
        assert len(holds) == len({r["id"] for r in holds})
        assert len(holds) == sum(r["modelCalls"] for r in rows)

        def usage(x):
            return tuple(x[k] for k in ("model", "input", "cache", "output"))

        assert Counter(
            usage(req) for row in rows for req in row["byRequest"]
        ) == Counter(usage(c) for c in charges)
        for metric in ("input", "output", "cache"):
            assert sum(r[metric] for r in rows) == sum(r[metric] for r in charges), (
                metric
            )
        reserved = sum(r["delta"] for r in ops)
        print(
            "工作进程记录",
            len(charges),
            "用量未知",
            sum(not r["known"] for r in charges),
            "合计",
            round(reserved, 7),
            "元",
        )
    return results


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("report", type=Path)
    p.add_argument("--split", choices=["dev", "frozen"], default="frozen")
    p.add_argument("--repeats", type=int, default=3)
    p.add_argument("--groups", default="base,memory,recovery,full")
    p.add_argument("--ledger", type=Path)
    a = p.parse_args()
    verify(
        a.report,
        a.split,
        ledger=a.ledger,
        expected_repeats=a.repeats,
        expected_groups=a.groups.split(","),
    )
