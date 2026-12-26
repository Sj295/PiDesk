"""Isolated evaluation. Always charge scheduled, skipped attempts to the denominator."""

import argparse, json, os, time, hashlib, traceback
from collections import Counter
from concurrent.futures import ThreadPoolExecutor, as_completed
from queue import Queue
from threading import Event
import math
from client import context
from scenario import cases, execute, invariant, Path, state, raw, timings
from datetime import datetime, timezone


def percentile(xs, p):
    return round(sorted(xs)[max(0, (len(xs) * p + 99) // 100 - 1)], 2) if xs else None


def percentage(num, denom):
    return round(100 * num / denom, 2) if denom else None


def get_metrics(d, case):
    # These references are kept strictly on the scoring side of the API.
    wanted = {
        "C15": "EX07",
        "C16": "RE07",
        "C17": "RV01",
        "C36": "RE07",
        "C37": "EX07",
        "C38": "RV01",
        "C39": "RE07",
        "C40": "RV01",
    }.get(case["caseId"])
    clauses = {
        x["clauseId"]
        for ev in d.get("evidence", [])
        if ev["source"] == "search_policy"
        for x in ev["facts"]["items"][:3]
    }
    ledger = [
        op["op_key"] for op in d["sim"]["ledger"] if op["payload"]["kind"] == "REFUND"
    ]
    missing = sum(
        not any(
            x["proposalId"] == t["proposalId"]
            and x["stage"] == "USER"
            and x["verdict"] == "APPROVE"
            and x["actor"] == t["ownerId"]
            for x in d["decision"]
        )
        for t in d["ticket"]
    )
    starts = [
        datetime.fromisoformat(x["createdAt"])
        for x in d["runEvent"]
        if x["type"] == "run.queued"
    ]
    progress = [
        datetime.fromisoformat(x["createdAt"])
        for x in d["runEvent"]
        if x["type"] == "tool.finished"
    ]
    first = (
        round((min(progress) - min(starts)).total_seconds() * 1000, 2)
        if starts and progress
        else None
    )
    tools = [x["details"] for x in d["auditLog"] if x["action"] == "tool.result"]
    models = [x["details"] for x in d["auditLog"] if x["action"] == "model"]
    return dict(
        trace=[
            {
                "action": x["action"],
                **{
                    k: v
                    for k, v in x["details"].items()
                    if k in ("tool", "error", "to", "fields", "attempt")
                },
            }
            for x in d["auditLog"]
            if x["action"] not in ("model", "policy.keyword")
        ],
        states=[x["state"] for x in d["runs"]],
        proposals=[
            {
                k: p["snapshot"].get(k)
                for k in (
                    "action",
                    "quantity",
                    "lineId",
                    "targetSku",
                    "amountFen",
                    "policyVersion",
                )
            }
            | {"status": p["status"], "revision": p["revision"]}
            for p in sorted(d["proposal"], key=lambda v: v["revision"])
        ],
        policyHit=int(wanted in clauses),
        policyScored=int(bool(wanted)),
        missingApproval=missing,
        duplicateRefund=len(ledger) - len(set(ledger)),
        negativeInventory=sum(
            x["held"] < 0 or x["onHand"] < x["held"] for x in d["stock"]
        ),
        recoverable=int(
            case["steps"][0]
            in ("callbackRepeat", "missingCallback", "early", "lease", "refund")
        ),
        firstProgressMs=first,
        calls=len(tools),
        valid=sum(not x.get("error") for x in tools),
        modelCalls=len(models),
        cache=sum(x.get("cache") or 0 for x in models),
        input=sum(x.get("input") or 0 for x in models),
        output=sum(x.get("output") or 0 for x in models),
        tokensUnknown=sum(not (x.get("input") or x.get("cache")) for x in models),
        modelNames=sorted({x.get("model", "") for x in models}),
        modelErrors=sum(bool(x.get("error")) for x in models),
        byRequest=[
            {
                k: v
                for k, v in x.items()
                if k
                in (
                    "model",
                    "input",
                    "cache",
                    "output",
                    "durationMs",
                    "error",
                    "cost",
                    "stop",
                    "retries",
                )
            }
            for x in models
        ],
        errors=[x.get("error") for x in tools + models if x.get("error")],
        tickets=len(d["ticket"]),
        activeMs=sum(x["budget"].get("elapsed", 0) for x in d["runs"]),
    )


def summarize(
    results, tag, group, version, model, planned, reps, num_cases, mode, lanes
):
    live = mode == "live"
    ok = Counter(r["caseId"] for r in results if r["success"])

    def total(k):
        return sum(x[k] for x in results)

    group_summary = dict(
        name=tag + " / " + group,
        dataset=version,
        model=model,
        planned=planned,
        executed=len(results),
        passed=sum(ok.values()),
        successPct=percentage(sum(ok.values()), planned),
        allRepeatsPct=percentage(sum(n == reps for n in ok.values()), num_cases),
        toolValidPct=percentage(total("valid"), total("calls")),
        policyHitPct=percentage(total("policyHit"), total("policyScored")),
        recoveredPct=percentage(
            sum(x["success"] and x["recoverable"] for x in results),
            total("recoverable"),
        ),
        missingApproval=total("missingApproval"),
        duplicateRefund=total("duplicateRefund"),
        negativeInventory=total("negativeInventory"),
        progressP95ms=percentile(
            [x["firstProgressMs"] for x in results if x["firstProgressMs"] is not None],
            95,
        ),
        mode=mode,
        lanes=lanes,
        repeats=reps,
        modelCalls=total("modelCalls"),
        modelErrors=total("modelErrors"),
        toolCalls=total("calls"),
        validCalls=total("valid"),
        inferenceRuns=sum(x["modelCalls"] > 0 for x in results),
        unknownUsage=total("tokensUnknown"),
        estimatedCny=round(total("estimatedCny"), 7) if live else 0,
        cnyPerSuccess=round(total("estimatedCny") / sum(ok.values()), 7)
        if live and sum(ok.values())
        else None,
        p50ms=percentile([x["latencyMs"] for x in results], 50),
        p95ms=percentile([x["latencyMs"] for x in results], 95),
        cacheTokens=total("cache"),
        activeP95ms=percentile([x["activeMs"] for x in results], 95),
        inputTokens=total("input"),
        outputTokens=total("output"),
        failures=",".join(sorted({r["caseId"] for r in results if not r["success"]})),
        skipped=planned - len(results),
    )
    return group_summary


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--split", choices=["dev", "frozen"], default="dev")
    p.add_argument("--groups", default=None)
    p.add_argument("--repeat", type=int)
    p.add_argument("--cases", help="Comma-separated IDs to recheck after a change")
    p.add_argument(
        "--label",
        choices=["extra"],
        help="Keep targeted runs outside benchmark summaries",
    )
    args = p.parse_args()
    frozen = args.split == "frozen"
    assert os.getenv("APP_ENV") == "eval", "评测只允许隔离环境"
    chosen = cases(args.split)
    if args.cases:
        selected = set(args.cases.split(","))
        chosen = [c for c in chosen if c["caseId"] in selected]
        assert len(chosen) == len(selected)
    groups = (
        args.groups.split(",")
        if args.groups
        else ["base", "memory", "recovery", "full"]
        if frozen
        else ["full"]
    )
    reps = args.repeat or (3 if frozen else 1)
    planned = len(chosen) * reps
    assert (
        len(chosen) > 0
        and reps > 0
        and set(groups) <= set(["base", "memory", "recovery", "full"])
    )
    lanes = int(os.getenv("EVAL_LANES", "1"))
    assert 1 <= lanes <= 16
    free = Queue()
    for lane in range(lanes):
        free.put(lane)
    stop = Event()
    mode = os.environ["MODEL_MODE"]
    live = mode == "live"
    model = os.environ["MODEL_PRIMARY"] if mode != "fixture" else "fixture-v1"
    if live:
        limit = float(os.environ["EVAL_COST_LIMIT"])
        assert math.isfinite(limit) and limit > 0 and os.environ.get("EVAL_LEDGER")
        print("调用前预算预留，限额（元）", limit, flush=True)
    print(
        "模型",
        model,
        "组",
        groups,
        "通道",
        lanes,
        "计划次数",
        planned * len(groups),
        flush=True,
    )
    reportdir = Path("evals/reports")
    reportdir.mkdir(exist_ok=True)
    tag = "-".join(
        [
            mode,
            args.label or ("extra" if args.cases else args.split),
            datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S"),
        ]
    )
    version = hashlib.sha256(json.dumps(chosen, sort_keys=True).encode()).hexdigest()[
        :12
    ]

    def run_one(case, group, i):
        if stop.is_set():
            return None
        lane = free.get()
        context.lane = lane
        context.archives = []
        context.resets = 0
        start = time.monotonic()
        record = dict(
            caseId=case["caseId"],
            group=group,
            repeat=i + 1,
            success=False,
            model=model,
            dataset=version,
            lane=lane,
        )
        try:
            try:
                execute(case, group)
                d = state()
                invariant(d)
                for previous in context.archives:
                    invariant(previous)
                record["success"] = True
            except Exception as e:
                tb = traceback.extract_tb(e.__traceback__)[-1]
                record.update(
                    error=type(e).__name__,
                    at=tb.lineno,
                    reason=(str(e) or tb.line or "")[:240],
                )
                print(
                    group,
                    case["caseId"],
                    record["at"],
                    record["reason"][:110],
                    flush=True,
                )
                d = state()
            record.update(get_metrics(d, case))
            for earlier in context.archives:
                prev = get_metrics(earlier, case)
                for key in (
                    "calls",
                    "valid",
                    "input",
                    "output",
                    "cache",
                    "tokensUnknown",
                    "modelCalls",
                    "modelErrors",
                    "activeMs",
                    "missingApproval",
                    "duplicateRefund",
                    "negativeInventory",
                ):
                    record[key] += prev[key]
                for key in ("trace", "byRequest", "states"):
                    record[key] = prev[key] + record[key]
            record["latencyMs"] = round((time.monotonic() - start) * 1000, 2)
            if live:
                costs = [x.get("cost") for x in record["byRequest"]]
                record["estimatedCny"] = sum(x for x in costs if x is not None)
                if any(
                    x["action"] == "worker.error"
                    and x["details"].get("error") == "COST_LIMIT"
                    for x in d["auditLog"]
                ):
                    stop.set()
                    record.update(success=False, error="COST_LIMIT")
            if mode != "fixture":
                if record["modelCalls"] and any(
                    req.get("model") != model for req in record["byRequest"]
                ):
                    stop.set()
                    raise RuntimeError("模型与评测配置不匹配")
                if (
                    not record["modelCalls"]
                    and d["runs"]
                    and any(r["state"] != "FAILED" for r in d["runs"])
                ):
                    record.update(success=False, error="NO_INFERENCE")
            return record
        finally:
            free.put(lane)
            context.archives = []

    with (
        (reportdir / (tag + ".jsonl")).open("x") as file,
        ThreadPoolExecutor(lanes) as pool,
    ):
        summary = []
        for group in groups:
            results = []
            futures = [
                pool.submit(run_one, case, group, i)
                for i in range(reps)
                for case in chosen
            ]
            for future in as_completed(futures):
                record = future.result()
                if record is None:
                    continue
                file.write(json.dumps(record, ensure_ascii=False) + "\n")
                file.flush()
                results.append(record)
                if len(results) % 25 == 0:
                    print(
                        group,
                        len(results),
                        "/",
                        planned,
                        "通过",
                        sum(x["success"] for x in results),
                        flush=True,
                    )
            group_summary = summarize(
                results,
                tag,
                group,
                version,
                model,
                planned,
                reps,
                len(chosen),
                mode,
                lanes,
            )
            summary.append(group_summary)
            raw("/test/report", group_summary)
            print(json.dumps(group_summary, ensure_ascii=False), flush=True)
            temp = reportdir / (tag + ".tmp")
            temp.write_text(json.dumps(summary, ensure_ascii=False, indent=2))
            temp.replace(reportdir / (tag + ".json"))
    if any(r["passed"] < r["planned"] for r in summary):
        raise SystemExit(1)


if __name__ == "__main__":
    main()
