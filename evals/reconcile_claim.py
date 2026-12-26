"""Re-score the entire C73 block after fixing lane propagation in the race harness.

Keeps both raw batches. Selection depends on the scenario ID, never success/failure.
"""

import json
import argparse
from pathlib import Path
from collections import Counter
from run import summarize
from check_report import verify


def read_rows(report):
    return [
        json.loads(line)
        for line in report.with_suffix(".jsonl").read_text().splitlines()
    ]


def key(row):
    return row["group"], row["repeat"], row["caseId"]


def reconcile(main, rerun):
    verify(main, "frozen")
    original = read_rows(main)
    extra = read_rows(rerun)
    revised = Counter(key(row) for row in original if row["caseId"] == "C73")
    assert len(revised) == 12
    assert Counter(map(key, extra)) == revised
    assert {r["model"] for r in original + extra} == {"deepseek-v4.1-flash-1214"}
    assert main.name.startswith("live-frozen-") and rerun.name.startswith("live-extra-")
    meta = json.loads(main.read_text())
    assert all(
        r["lanes"] == meta[0]["lanes"] and r["repeats"] == 3
        for r in json.loads(rerun.read_text())
    )
    original_id = meta[0]["dataset"]
    replacements = {key(r): r for r in extra}
    rows = []
    for old in original:
        item = replacements.get(key(old), old)
        rows.append(
            {
                **item,
                "dataset": original_id,
                "sourceRun": rerun.stem if key(old) in revised else main.stem,
                "sourceDataset": item["dataset"],
            }
        )
    target = rerun.with_name(rerun.name.replace("live-extra-", "live-reviewed-"))
    groups = []
    for source in meta:
        group = source["name"].split(" / ")[1]
        data = [x for x in rows if x["group"] == group]
        result = summarize(
            data,
            target.stem,
            group,
            original_id,
            source["model"],
            source["planned"],
            3,
            70,
            "live",
            source["lanes"],
        )
        result.update(retested="C73 (3/3)", originalRun=main.stem, retestRun=rerun.stem)
        groups.append(result)
    target.with_suffix(".jsonl").write_text(
        "".join(json.dumps(x, ensure_ascii=False) + "\n" for x in rows)
    )
    target.write_text(json.dumps(groups, indent=2, ensure_ascii=False))
    verify(target, "frozen")
    print("核对汇总", target)


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("main", type=Path)
    p.add_argument("rerun", type=Path)
    args = p.parse_args()
    reconcile(args.main, args.rerun)
