"""Reprice the captured Pi usage locally. No network or model access."""

from collections import defaultdict
from pathlib import Path
from decimal import Decimal
import argparse
import json


def cost(input_tokens, output_tokens, read_tokens, busy=False, cache=True):
    # Pi normalizes input tokens to exclude cache reads. Charge them only once.
    amount = (
        Decimal(input_tokens)
        + Decimal(output_tokens) * 4
        + Decimal(read_tokens) * (Decimal("0.02") if cache else 1)
    )
    return amount * (2 if busy else 1) / 1_000_000


def samples(path):
    data = json.loads(path.read_text())
    groups = defaultdict(list)
    for e in data["events"]:
        if e["action"] == "model":
            groups[e["runId"]].append(e["details"])
    out = []
    for t in data["tickets"]:
        group = groups[t["runId"]]
        counts = [sum(e[k] for e in group) for k in ("input", "output", "cache")]
        out.append(
            {
                "case": t["action"],
                "requests": len(group),
                "input": counts[0],
                "output": counts[1],
                "cache": counts[2],
                "offPeak": cost(*counts),
                "peak": cost(*counts, busy=True),
                "offPeakUncached": cost(*counts, cache=False),
                "peakUncached": cost(*counts, True, False),
            }
        )
    return out


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--runs", type=int, default=840)
    p.add_argument(
        "--trace", type=Path, default=Path(__file__).parent / "samples/usage.json"
    )
    args = p.parse_args()
    s = samples(args.trace)
    for r in s:
        print(json.dumps(r, default=str))
    print("等权外推", args.runs, "次，单位为人民币元")
    for k in ("offPeak", "peak", "offPeakUncached", "peakUncached"):
        print(k, round(sum(x[k] for x in s) * args.runs / len(s), 2))
