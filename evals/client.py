from __future__ import annotations
import os, time, uuid, httpx
from concurrent.futures import ThreadPoolExecutor
from test_contract import read, validate, score_c03

BASE = os.getenv("API_INTERNAL_URL", "http://127.0.0.1:18101")
WEB = os.getenv("WEB_PORT", "5193")
from threading import local

context = local()


def lane_headers():
    n = getattr(context, "lane", 0)
    return {"X-Eval-Lane": str(n), "X-Eval-Link": os.environ["EVAL_LINK"]} if n else {}


timings = []
_internal = httpx.Client(trust_env=False, timeout=15)


def raw(path, body=None, method="POST", worker=False, **kwargs):
    headers = {
        "Authorization": "Bearer "
        + os.environ["WORKER_SECRET" if worker else "EVAL_SECRET"]
    }
    res = _internal.request(
        method, BASE + path, headers={**headers, **lane_headers()}, json=body
    )
    if res.status_code == 204:
        return
    assert res.status_code == kwargs.get("status", 200), (
        path,
        res.status_code,
        res.text[:400],
    )
    return res.json()


def reset(**kw):
    assert os.environ.get("APP_ENV") in ("test", "eval")
    if hasattr(context, "archives") and getattr(context, "resets", 0) > 0:
        context.archives.append(state())
    context.resets = getattr(context, "resets", 0) + 1
    return raw("/test/reset", kw)


def fault(**kw):
    return raw("/test/faults", kw)


def state():
    return raw("/test/state", method="GET")


def find(items, key, value):
    return next(x for x in items if x[key] == value)


def wait_for(get, condition, timeout=12):
    until = time.monotonic() + timeout
    while time.monotonic() < until:
        result = get()
        if condition(result):
            return result
        time.sleep(0.045 if os.getenv("MODEL_MODE") == "fixture" else 0.19)
    raise AssertionError(str(result)[:700])


class User:
    def __init__(self, uid="U7"):
        self.http = httpx.Client(
            base_url=BASE + "/api/v1/",
            headers=lane_headers(),
            trust_env=False,
            timeout=10,
        )
        self.uid = uid
        r = self.http.post("sessions", json={"userId": uid})
        assert r.status_code == 200, r.text
        self.http.headers.update({"X-CSRF-Token": r.json()["csrf"]})

    def req(self, path, body=None, key=None, status=None, method=None):
        start = time.monotonic()
        method = method or ("GET" if body is None else "POST")
        res = self.http.request(
            method,
            path,
            json=body,
            headers={"Idempotency-Key": key or str(uuid.uuid4())},
        )
        timings.append((time.monotonic() - start) * 1000)
        assert res.status_code in ([status] if status else [200, 202]), (
            path,
            res.status_code,
            res.text[:300],
        )
        return res.json()

    def start(self, text, **kw):
        return self.req("runs", dict(text=text, **kw))["runId"]

    def wait(self, rid):
        return wait_for(
            lambda: self.req("runs/" + rid),
            lambda x: x["state"] not in ("RUNNING", "QUEUED"),
            95 if os.getenv("MODEL_MODE") != "fixture" else 10,
        )

    def ask(self, text, **kw):
        return self.wait(self.start(text, **kw))

    def reply(self, r, text):
        self.req(
            "runs/" + r["id"] + "/messages",
            dict(text=text, expectedIntentRev=r["intentRev"]),
        )
        return self.wait(r["id"])

    def confirm(
        self, r, key=None, stage="USER", verdict="APPROVE", reason="核对通过", **kw
    ):
        p = r["proposal"]
        return self.req(
            "proposals/" + p["id"] + "/decisions",
            dict(revision=p["revision"], stage=stage, verdict=verdict, reason=reason),
            key=key,
            **kw,
        )

    def ticket(self, tid):
        return self.req("tickets/" + tid)

    def ship(self, tid):
        return self.req(
            "tickets/" + tid + "/shipments",
            dict(
                carrier="顺丰",
                trackingNo="SF12345678",
                expectedVersion=self.ticket(tid)["version"],
            ),
        )

    def closed(self, tid, expected="CLOSED"):
        return wait_for(lambda: self.ticket(tid), lambda x: x["state"] == expected, 20)


def revised(u, text=None):
    r = u.ask(text or read("evals/cases/dev/C02.json")["text"])
    assert r["state"] == "WAIT_CONFIRM", str(r)[:1000]
    p = r["proposal"]
    validate("proposal", p)
    assert p["quantity"] == 1 and p["amountFen"] == 12900 and p["targetSku"] == "B-L"
    d = state()
    assert not d["ticket"] and all(x["held"] == 0 for x in d["stock"])
    fault(stock=0)
    result = u.confirm(r)
    assert result["outcome"] == "REPLAN" and result["ticketId"] is None
    r2 = u.wait(r["id"])
    validate("invalidated", find(r2["events"], "type", "proposal.invalidated")["data"])
    assert r2["state"] == "WAIT_INPUT" and "藏青" in r2["messages"][-1]["content"], r2[
        "messages"
    ]
    u.confirm(r, status=409)
    r3 = u.reply(r2, "好的，那就换一件藏青色 L 码。")
    assert (
        r3["state"] == "WAIT_CONFIRM"
        and r3["proposal"]["targetSku"] == "N-L"
        and r3["proposal"]["id"] != p["id"]
    ), r3["messages"]
    assert not state()["ticket"]
    return r3


def retry20(u, r):
    key = str(uuid.uuid4())
    receipts = [u.confirm(r, key)]
    with ThreadPoolExecutor(6) as pool:
        receipts += list(pool.map(lambda _: u.confirm(r, key), range(20)))
    for rec in receipts:
        validate("receipt", rec)
    assert all(x == receipts[0] for x in receipts)
    d = state()
    score_c03(
        [x["ticketId"] for x in receipts],
        {"N-L": find(d["stock"], "sku", "N-L")["held"]},
        {"L1": find(d["orderLine"], "id", "L1")["active"]},
        len(d["ticket"]),
    )
    assert (
        len([i for i in d["requests"] if i["requestKey"] == key]) == 1
        and not d["operation"]
    )
    return receipts[0]["ticketId"]
