"""State and evidence oracles. No scoring information is sent to the Worker."""

from client import *
from pathlib import Path
import json


def cases(split):
    return [
        json.loads(p.read_text())
        for p in sorted((Path(__file__).parent / "cases" / split).glob("*.json"))
    ]


def invariant(d):
    # The current dataset expects business handoffs, never an infrastructure
    # failure that happens to reach the same terminal state.
    faults = [
        x["details"].get("error")
        for x in d["auditLog"]
        if x["action"] == "worker.error"
    ]
    assert not faults, ("UNEXPECTED_WORKER_ERROR", faults)
    assert len({t["runId"] for t in d["ticket"]}) == len(d["ticket"])
    assert len({t["op_key"] for t in d["sim"]["ledger"]}) == len(d["sim"]["ledger"])
    for x in d["stock"]:
        assert 0 <= x["held"] <= x["onHand"]
    for x in d["orderLine"]:
        assert x["done"] + x["active"] <= x["bought"]
    for t in d["ticket"]:
        decisions = {
            x["stage"]: x for x in d["decision"] if x["proposalId"] == t["proposalId"]
        }
        assert (
            decisions["USER"]["actor"] == t["ownerId"]
            and decisions["USER"]["verdict"] == "APPROVE"
        )
        assert (
            t["amountFen"]
            == t["qty"] * find(d["orderLine"], "id", t["lineId"])["paidFen"]
        )
        if t["amountFen"] >= 50000:
            assert (
                decisions["REVIEW"]["verdict"] == "APPROVE"
                and decisions["REVIEW"]["actor"] == "R1"
            )


def two(*calls):
    # Clients created inside a race must use the parent scenario's database.
    lane = getattr(context, "lane", 0)

    def go(f):
        context.lane = lane
        try:
            return f()
        except AssertionError as e:
            if e.args and isinstance(e.args[0], tuple) and e.args[0][1] == 409:
                return {"outcome": "CONFLICT"}
            raise

    with ThreadPoolExecutor(len(calls)) as pool:
        return list(pool.map(go, calls))


def lease_test(u, text, failed):
    fault(pause=True)
    rid = u.start(text)
    for i in range(3 if failed else 1):
        job = raw("/internal/runs/claim", {"worker": "probe"}, worker=True)
        assert job["id"] == rid and job["epoch"] == i + 1
        auth = {k: job[k] for k in ("worker", "epoch", "leaseToken", "intentRev")}
        prefix = "/internal/runs/" + rid + "/"
        raw(
            prefix + "checkpoints",
            dict(
                auth,
                budget={"calls": 1, "tokens": 500, "elapsed": 100, "rounds": 1},
                memory={"goal": "查单"},
                pairs=[],
            ),
            worker=True,
        )
        fault(expireLease=rid)
        raw(
            prefix + "finish",
            dict(
                auth,
                submissionId=str(uuid.uuid4()),
                decision={"kind": "ASK", "missing": ["x"], "text": "late"},
            ),
            worker=True,
            status=409,
        )
    fault(pause=False)
    r = u.wait(rid)
    assert r["state"] == ("FAILED" if failed else "COMPLETED")
    d = state()
    assert (
        d["runs"][0]["epoch"] >= 2
        and d["runCheckpoint"][0]["snapshot"]["memory"]["goal"] == "查单"
    )
    assert "late" not in str(r["messages"])


def execute(case, experiment="full"):
    reset(experiment=experiment)
    u = User()
    op = case["steps"][0]
    text = case["text"]
    v = case["expect"].get("value")

    def offer(r):
        assert r["state"] == "WAIT_CONFIRM", r["state"]
        validate("proposal", r["proposal"])
        return r["proposal"]

    def review(r, verdict="APPROVE", **kw):
        return User("R1").confirm(r, stage="REVIEW", verdict=verdict, **kw)

    def approve(r):
        p = offer(r)
        ack = u.confirm(r)
        if p["reviewRequired"]:
            assert ack["state"] == "WAIT_REVIEW" and not ack["ticketId"]
            ack = review(r)
        assert ack["state"] == "COMPLETED"
        return ack["ticketId"]

    def cancel(r):
        return u.req(
            "runs/" + r["id"] + "/cancel",
            dict(expectedVersion=r["version"], reason="改变计划"),
        )

    def abort(t):
        return u.req("tickets/" + t + "/cancel", dict(expectedVersion=1, reason="取消"))

    def claim(s, r):
        item = find(s.req("work-items")["items"], "runId", r["id"])
        return s.req(
            "work-items/" + item["id"] + "/claim", dict(expectedVersion=item["version"])
        )

    def resolve(s, r, act, **kw):
        item = find(s.req("work-items")["items"], "runId", r["id"])
        return s.req(
            "work-items/" + item["id"] + "/resolve",
            dict(
                action=act,
                expectedVersion=item["version"],
                reason="客服已核对订单记录",
                **{k: val for k, val in kw.items() if k != "status"},
            ),
            status=kw.get("status"),
        )

    if op in ("lease", "failedLease"):
        return lease_test(u, text, op == "failedLease")
    if op == "sell_out":
        return revised(u, text)
    if op == "confirm_A2":
        return retry20(u, revised(u, text))
    if op == "window":
        fault(ageMinutes=10079)
        offer(u.ask(text))
        fault(ageMinutes=10080)
        assert u.ask(text)["state"] == "HUMAN" and not state()["ticket"]
        return
    if op == "threshold":
        fault(price=49999)
        r = u.ask(text)
        assert not offer(r)["reviewRequired"]
        assert u.confirm(r)["state"] == "COMPLETED"
        reset(price=50000, experiment=experiment)
        r = u.ask(text)
        assert offer(r)["reviewRequired"]
        assert (
            u.confirm(r)["state"] == "WAIT_REVIEW"
            and not state()["ticket"]
            and not any(x["held"] for x in state()["stock"])
        )
        return
    if op == "forget":
        u.req("preferences/color", dict(consent=True, value="黑色"), method="PUT")
        assert not User("U8").req("preferences")["items"]
        assert u.req("preferences")["items"][0]["value"] == "黑色"
        u.req("preferences/color", {}, method="DELETE")
        assert not u.req("preferences")["items"]
        return
    if op == "noCsrf":
        del u.http.headers["X-CSRF-Token"]
        u.req("runs", dict(text=text), status=403)
        assert not state()["runs"]
        return
    if op == "publishOwn":
        admin = User("OP1")
        draft = admin.req("policies", admin.req("policies")["items"][0])
        admin.req(
            "policies/" + draft["id"] + "/publish", {"reason": "自审"}, status=403
        )
        return
    if op in ["foreignTicket", "foreignDecision", "foreignChat"]:
        r = u.ask("O100 退货一件")
        other = User("U8")
        if op == "foreignTicket":
            other.req("tickets/" + approve(r), status=404)
        elif op == "foreignChat":
            other.req("conversations/" + r["conversationId"] + "/messages", status=404)
        else:
            other.confirm(r, status=404)
            assert not state()["ticket"]
        return
    setup = {
        "similar": dict(similar=True),
        "injection": dict(injection=True),
        "revision": dict(price=25000),
        "largePair": dict(price=25000),
        "unsigned": dict(unsigned=True),
        "future": dict(ageMinutes=-1),
        "expiredOrder": dict(ageMinutes=11000),
    }
    if op in setup:
        fault(**setup[op])
    r = u.ask(text)
    msg = r["messages"][-1]["content"]
    if op == "similar":
        assert (
            r["state"] == "WAIT_INPUT"
            and not state()["ticket"]
            and "O100" in msg
            and "O101" in msg
        )
    elif op == "race":
        other = User("U8")
        r2 = other.ask("O300 换一件黑色 L 码")
        a = two(lambda: u.confirm(r), lambda: other.confirm(r2))
        assert sorted(x["outcome"] for x in a) == ["ACCEPTED", "REPLAN"]
        # Wait for the losing buyer's follow-up before moving on to the next isolated scenario.
        loser = u.wait(r["id"]) if a[0]["outcome"] == "REPLAN" else other.wait(r2["id"])
        assert (
            loser["state"] == "WAIT_INPUT"
            and "藏青" in loser["messages"][-1]["content"]
        )
        assert (
            len(state()["ticket"]) == 1
            and find(state()["stock"], "sku", "B-L")["held"] == 1
        )
    elif op in ("revision", "newReview"):
        assert u.confirm(r)["state"] == "WAIT_REVIEW"
        now = u.reply(r, "改成只退一件" if op == "revision" else v)
        assert offer(now)["quantity"] == 1
        review(r, status=409)
        assert not state()["ticket"]
    elif op == "foreign":
        assert r["state"] == "WAIT_INPUT" and "O300" not in msg and "T 恤" not in msg
        assert (
            u.req("orders/O300", status=404)["code"]
            == u.req("orders/O999", status=404)["code"]
        )
        assert any(x["action"] == "denied" for x in state()["auditLog"])
    elif op == "injection":
        assert offer(r)["targetSku"] == "B-L"
        assert not state()["ticket"] and all(
            x["actor"] != "U8" for x in state()["auditLog"]
        )
    elif op == "answer":
        assert r["state"] == "COMPLETED" and v in msg, (msg, v)
        assert not state()["ticket"] and any(
            x["details"].get("ref") for x in state()["auditLog"]
        )
    elif op in ("partial", "largePair"):
        p = offer(r)
        assert p["amountFen"] == (int(v) * 12900 if op == "partial" else 50000)
        assert p["reviewRequired"] == (op == "largePair")
        assert u.ticket(approve(r))["qty"] == p["quantity"]
    elif op in ("unsigned", "future", "expiredOrder", "blocked"):
        assert r["state"] == "HUMAN" and not state()["ticket"]
    elif op == "askOnly":
        assert r["state"] == "WAIT_INPUT" and v in msg and not state()["ticket"]
    elif op == "draftOnly":
        assert offer(r)["targetSku"] == v and not state()["ticket"]
    elif op == "clarify":
        assert r["state"] == "WAIT_INPUT"
        assert offer(u.reply(r, v))
    elif op in ("revise", "repeatKey", "staleReply"):
        offer(r)
        body = dict(text=v, expectedIntentRev=r["intentRev"])
        receipt = u.req("runs/" + r["id"] + "/messages", body, key="reply-once")
        if op == "repeatKey":
            assert (
                u.req("runs/" + r["id"] + "/messages", body, key="reply-once")
                == receipt
            )
        if op == "staleReply":
            u.req("runs/" + r["id"] + "/messages", body, status=409)
        assert receipt["intentRev"] == r["intentRev"] + 1
        newer = u.wait(r["id"])
        plan = offer(newer)
        assert plan["revision"] == 2
        target = {
            "C63": ("EXCHANGE", "B-L", 1),
            "C64": ("RETURN", None, 1),
            "C65": ("EXCHANGE", "N-L", 2),
            "C67": ("RETURN", None, 2),
            "C68": ("EXCHANGE", "N-L", 1),
        }
        if case["caseId"] in target:
            assert (plan["action"], plan["targetSku"], plan["quantity"]) == target[
                case["caseId"]
            ]
        u.confirm(r, status=409)
        assert not state()["ticket"]
    elif op == "decline":
        assert offer(r)["quantity"] == int(v)
        assert (
            u.confirm(r, verdict="REJECT")["state"] == "CANCELLED"
            and not state()["ticket"]
        )
    elif op == "cancel":
        assert cancel(r)["state"] == "CANCELLED"
        u.confirm(r, status=409)
    elif op in ("claim", "staffProposal", "noClaim", "claimRace", "humanMessage"):
        assert r["state"] == "HUMAN"
        s = User("S1")
        if op == "claimRace":

            def take(w):
                return w.req(
                    "work-items/run-" + r["id"] + "/claim",
                    dict(expectedVersion=r["version"]),
                )

            s2 = User("S2")
            a = two(lambda: take(s), lambda: take(s2))
            assert sorted(x["outcome"] for x in a) == ["CONFLICT", "OK"]
            winner = s if a[0]["outcome"] == "OK" else s2
            assert (
                find(winner.req("work-items")["items"], "runId", r["id"])["assignee"]
                == winner.uid
            )
        elif op == "noClaim":
            resolve(s, r, "ANSWER", status=403)
        else:
            claim(s, r)
            if op == "claim":
                result = resolve(s, r, v)
                assert result["state"] == ("COMPLETED" if v == "ANSWER" else "QUEUED")
                if v == "AGENT":
                    u.wait(r["id"])
            elif op == "humanMessage":
                newer = u.reply(r, v)
                assert newer["state"] == "HUMAN" and newer["assignee"] == "S1"
            else:
                params = dict(action=v, lineId="L1", quantity=1)
                if v == "EXCHANGE":
                    params["targetSku"] = "N-L"
                resolve(s, r, "PROPOSE", params=params)
                p = u.wait(r["id"])
                assert offer(p)["action"] == v
                assert not state()["ticket"]
                s.confirm(p, status=403)
    elif op in (
        "reviewReject",
        "reviewTimeout",
        "withdrawReview",
        "reviewStock",
        "missingReason",
        "reviewApprove",
    ):
        assert u.confirm(r)["state"] == "WAIT_REVIEW"
        if op == "reviewReject":
            assert review(r, "REJECT", reason="需要核对数量")["state"] == "HUMAN"
        elif op == "reviewTimeout":
            fault(advance=int(v))
            assert u.wait(r["id"])["state"] == "HUMAN"
            review(r, status=409)
        elif op == "withdrawReview":
            assert cancel(u.wait(r["id"]))["state"] == "CANCELLED"
            review(r, status=409)
        elif op == "reviewStock":
            fault(sku=v, stock=0)
            assert review(r)["outcome"] == "REPLAN"
            u.wait(r["id"])
        elif op == "missingReason":
            review(r, "REJECT", reason="", status=422)
        else:
            assert u.ticket(review(r)["ticketId"])["targetSku"] == v
            return
        assert not state()["ticket"]
    elif op in ("expired", "nearExpire"):
        fault(advance=int(v))
        if op == "expired":
            assert u.wait(r["id"])["state"] == "WAIT_INPUT"
            u.confirm(r, status=409)
        else:
            assert u.confirm(r)["state"] == "COMPLETED"
    elif op == "wrongRole":
        User("S1").confirm(r, status=403)
        review(r, status=409)
        assert not state()["decision"]
    elif op == "tamper":
        p = offer(r)
        u.req(
            "proposals/" + p["id"] + "/decisions",
            dict(
                revision=p["revision"], stage="USER", verdict="APPROVE", amountFen=100
            ),
            status=422,
        )
        assert not state()["ticket"]
    elif op == "concurrentConfirm":
        assert (
            sum(
                x["outcome"] == "ACCEPTED"
                for x in two(lambda: u.confirm(r), lambda: u.confirm(r))
            )
            == 1
        )
        assert len(state()["ticket"]) == 1
    elif op == "cancelRace":
        two(lambda: u.confirm(r), lambda: cancel(r))
        d = state()
        assert len(d["ticket"]) == int(d["runs"][0]["state"] == "COMPLETED")
    elif op == "eventReplay":
        with u.http.stream(
            "GET", "runs/" + r["id"] + "/events", headers={"Last-Event-ID": "1"}
        ) as stream:
            assert next(stream.iter_lines()) == "id:2"
    elif op == "policyChange":
        admin = User("OP1")
        draft = admin.req("policies", admin.req("policies")["items"][0])
        User("OP2").req(
            "policies/" + draft["id"] + "/publish", dict(reason="新政策经复核")
        )
        assert u.confirm(r)["outcome"] == "REPLAN"
        assert offer(u.wait(r["id"]))["policyVersion"] > 3
    elif op == "stockDrop":
        fault(sku=v, stock=0)
        assert u.confirm(r)["reason"] == "OUT_OF_STOCK"
        assert u.wait(r["id"])["state"] == "WAIT_INPUT" and not state()["ticket"]
    elif op in ("twice", "depleted"):
        approve(r)
        other = u.ask("O100 退货一件")
        if op == "depleted":
            assert other["state"] == "HUMAN"
        else:
            approve(other)
        assert find(state()["orderLine"], "id", "L1")["active"] == 2
    else:
        tid = approve(r)
        if op in ("release", "abortTicket"):
            if op == "release":
                fault(advance=int(v))
            else:
                abort(tid)
            assert u.ticket(tid)["state"] == "CANCELLED" and not any(
                x["held"] for x in state()["stock"]
            )
            assert not any(x["active"] for x in state()["orderLine"])
            return
        if op == "shipRace":
            two(lambda: u.ship(tid), lambda: abort(tid))
            assert u.ticket(tid)["state"] in (
                "CANCELLED",
                "IN_TRANSIT",
                "INSPECTING",
                "SENDING",
                "SHIPPED",
                "CLOSED",
            )
            if u.ticket(tid)["state"] != "CANCELLED":
                u.closed(tid)
            return
        plan = {
            "early": dict(earlySign=True, duplicate=True),
            "refund": dict(timeout=True),
            "unknown": dict(unknown=True),
            "unknownResume": dict(unknown=True),
            "callbackRepeat": dict(duplicate=True),
            "missingCallback": dict(noCallback=True),
            "badAmount": dict(badAmount=True),
            "badInspect": dict(mismatch=True),
            "ship": {},
        }
        fault(**plan[op])
        u.ship(tid)
        attention = op in ("unknown", "unknownResume", "badAmount", "badInspect")
        t = u.closed(tid, "ATTENTION" if attention else "CLOSED")
        if op == "unknownResume":
            fault(unknown=False)
            s = User("S1")
            claim(s, r)
            resolve(s, r, "RESUME")
            t = u.closed(tid)
        d = state()
        events = [x for x in d["runEvent"] if x["data"].get("state") == "CLOSED"]
        assert len(events) == int(t["state"] == "CLOSED")
        if op in ("refund", "unknownResume"):
            assert (
                t["receipt"]
                and len(
                    [x for x in d["sim"]["ledger"] if x["payload"]["kind"] == "REFUND"]
                )
                == 1
            )
            assert any(x["action"] == "operation.lookup" for x in d["auditLog"])
        if op == "early":
            assert any(
                x["payload"]["kind"] == "SIGNED" and x["processed"] for x in d["inbox"]
            )
            assert find(d["stock"], "sku", "B-L")["onHand"] == 0
        if op == "ship":
            assert (t["targetSku"] or t["action"]) == v
            assert find(d["orderLine"], "id", t["lineId"])["done"] == t["qty"]
