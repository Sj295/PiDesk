"""Adversarial business input, race, expiry and session regressions on the test app."""

import os
import pytest
from client import BASE, User, state, reset, fault, httpx, raw
from scenario import invariant

FAKE_PHONE = "19" + "0" * 9

pytestmark = pytest.mark.skipif(
    os.getenv("APP_ENV") != "test", reason="test environment only"
)


@pytest.fixture
def u():
    reset()
    yield User()
    invariant(state())


def test_expired_session(u):
    u.req("sessions/current", {}, method="DELETE")
    u.req("orders", status=401)


def test_csrf_per_login(u):
    original = u.http.headers["X-CSRF-Token"]
    new = u.http.post("sessions", json={"userId": "U7"}).json()
    assert new["csrf"] != original
    u.req("runs", {"text": "查订单"}, status=403)
    assert not state()["runs"]


def test_missing_key(u):
    assert u.http.post("runs", json={"text": "查订单"}).status_code == 400
    assert not state()["runs"]


def test_changed_idempotency_body(u):
    r = u.ask("O100 换一件 L 码")
    ticket = u.confirm(r, key="fixed")
    u.confirm(r, verdict="REJECT", reason="不换了", key="fixed", status=409)
    assert u.confirm(r, key="fixed") == ticket
    assert len(state()["ticket"]) == 1


def test_stale_cancel(u):
    r = u.ask("O100 换一件 L 码")
    next = u.reply(r, "改为藏青色")
    u.req(
        "runs/" + r["id"] + "/cancel",
        dict(expectedVersion=r["version"], reason="旧窗口"),
        status=409,
    )
    assert next["state"] == "WAIT_CONFIRM"


@pytest.mark.parametrize("value", [1.5, 1.0, False, 0, -1, 2**70, "1", None])
def test_malformed_revision(u, value):
    r = u.ask("O100 退货一件")
    resp = u.http.post(
        "proposals/" + r["proposal"]["id"] + "/decisions",
        json=dict(stage="USER", verdict="APPROVE", revision=value),
        headers={"Idempotency-Key": "badRevision"},
    )
    assert resp.status_code in (400, 409, 422), resp.text[:180]
    assert not state()["ticket"]


def test_no_foreign_link(u):
    r = u.ask("O100 退货一件")
    tid = u.confirm(r)["ticketId"]
    User("U8").req("runs", dict(text="查看进度", ticketId=tid), status=404)
    User("U8").req(
        "runs", dict(text="请继续", conversationId=r["conversationId"]), status=404
    )


def test_access_and_roles(u):
    for path in ("work-items", "traces", "evaluations", "metrics", "case-notes"):
        u.req(path, status=403)
    User("S1").req("orders", status=403)
    User("R1").req("tickets", status=403)
    User("OP1").req("runs", dict(text="发起"), status=403)


def test_pref_consent_and_expiration(u):
    u.req("preferences/color", dict(value="蓝色"), status=422, method="PUT")
    u.req("preferences/size", dict(value="L", consent=True), method="PUT")
    assert u.req("preferences")["items"][0]["value"] == "L"
    fault(advance=90 * 86400)
    assert u.req("preferences")["items"] == []


def test_query_pages(u):
    first = u.req("orders?limit=1")
    second = u.req("orders?limit=1&cursor=" + first["nextCursor"])
    assert first["items"][0]["orderId"] != second["items"][0]["orderId"]
    assert second["nextCursor"] is None
    u.req("orders?limit=101", status=422)
    u.req("orders?cursor=-1", status=422)
    assert u.req("orders?keyword=夹克")["items"][0]["orderId"] == "O200"


def test_user_ship_params(u):
    t = u.confirm(u.ask("O100 换一件 L 码"))["ticketId"]
    for v in ["短号", " ", "A" * 33]:
        u.req(
            "tickets/" + t + "/shipments",
            dict(carrier="顺丰", trackingNo=v, expectedVersion=1),
            status=422,
        )
    assert not state()["operation"]
    u.ship(t)
    u.req(
        "tickets/" + t + "/cancel",
        dict(expectedVersion=1, reason="发货后撤销"),
        status=409,
    )
    t = u.closed(t)
    assert t["receipt"] and len(t["shipments"]) == 2
    r = u.ask("查一下售后进度", ticketId=t["id"])
    assert t["receipt"] in r["messages"][-1]["content"]


def test_cancel_and_apply_again(u):
    r = u.ask("O100 换一件 L 码")
    ack = u.confirm(r)
    t = ack["ticketId"]
    result = u.req("runs/" + r["id"] + "/cancel", dict(expectedVersion=r["version"]))
    assert result["ticketId"] == t
    u.req("tickets/" + t + "/cancel", dict(reason="不换", expectedVersion=1))
    assert all(x["held"] == 0 for x in state()["stock"])
    assert u.confirm(u.ask("O100 换一件 L 码"))["ticketId"] != t


def test_preferences_redacted(u):
    r = u.ask(f"找客服，手机号{FAKE_PHONE}，邮箱abc@example.invalid，住址虚构街道")
    assert all(
        x not in str(r["messages"])
        for x in [FAKE_PHONE, "abc@example.invalid", "虚构街道"]
    )


def test_human_cancel_resolves(u):
    r = u.ask("人工客服")
    u.req(
        "runs/" + r["id"] + "/cancel",
        dict(expectedVersion=r["version"], reason="已解决"),
    )
    assert not User("S1").req("work-items")["items"]
    assert state()["handoff"][0]["resolvedAt"] is not None


def test_human_campaign(u):
    s = User("S1")
    r = u.ask("找客服")
    item = s.req("work-items")["items"][0]
    base = "work-items/" + item["id"]
    s.req(base + "/claim", dict(expectedVersion=item["version"]))

    def propose(qty):
        x = s.req("work-items")["items"][0]
        return s.req(
            base + "/resolve",
            dict(
                expectedVersion=x["version"],
                reason="复核明细",
                action="PROPOSE",
                params=dict(lineId="L1", action="RETURN", quantity=qty),
            ),
        )

    propose(1)
    old = u.wait(r["id"])
    assert u.reply(old, "改成两件")["state"] == "HUMAN"
    propose(2)
    u.confirm(old, status=409)
    assert u.ticket(u.confirm(u.wait(r["id"]))["ticketId"])["qty"] == 2
    assert state()["handoff"][0]["resolvedAt"]


def test_case_notes(u):
    tid = u.confirm(u.ask("O100 退货一件"))["ticketId"]
    s = User("S1")
    s.req("case-notes", dict(ticketId=tid, body="尚未寄回"), status=404)
    u.ship(tid)
    u.closed(tid)
    case = s.req(
        "case-notes", dict(ticketId=tid, body=f"客户手机号{FAKE_PHONE}，核对签收")
    )["id"]
    s.req("case-notes/" + case + "/review", dict(verdict="APPROVED"), status=403)
    ops = User("OP2")
    assert FAKE_PHONE not in str(ops.req("case-notes"))
    ops.req("case-notes/" + case + "/review", dict(verdict="APPROVED"))
    ops.req("case-notes/" + case + "/review", dict(verdict="REJECTED"), status=409)


def test_policy_rollback(u):
    a, b = User("OP1"), User("OP2")
    old = a.req("policies")["items"][0]
    changed = {
        **old,
        "windowHours": 48,
        "markdown": old["markdown"].replace("168 小时", "48 小时"),
    }
    draft = a.req("policies", changed)
    assert len(u.req("policies")["items"]) == 1
    b.req("policies/" + draft["id"] + "/publish", {"reason": "缩短时限"})
    assert u.ask("O100 退货一件")["state"] == "HUMAN"
    newer = a.req("policies", old)
    b.req("policies/" + newer["id"] + "/publish", {"reason": "恢复时限"})
    assert u.ask("O100 退货一件")["proposal"]["policyVersion"] > 4


def test_inconsistent_policy(u):
    a = User("OP1")
    old = a.req("policies")["items"][0]
    for bad in [
        dict(windowHours=200),
        dict(reviewFen=30001),
        dict(markdown=old["markdown"].replace("168 小时", "48 小时", 1)),
        dict(markdown=old["markdown"].replace("RE07", "EX07")),
    ]:
        a.req("policies", {**old, **bad}, status=422)
    assert len(a.req("policies")["items"]) == 1


def test_stale_worker_fence(u):
    fault(pause=True)
    rid = u.start("我想退O100一件")
    job = raw("/internal/runs/claim", dict(worker="probe"), worker=True)
    lease = {k: job[k] for k in ("epoch", "worker", "intentRev", "leaseToken")}
    u.req("runs/" + rid + "/messages", dict(text="改为两件", expectedIntentRev=1))
    for path in ("events", "heartbeat", "checkpoints"):
        raw("/internal/runs/" + rid + "/" + path, lease, worker=True, status=409)
    fault(pause=False)
    assert u.wait(rid)["proposal"]["quantity"] == 2


def test_hidden_routes(u):
    with httpx.Client(base_url=BASE, trust_env=False) as client:
        for url in ("/internal/runs/claim", "/mcp", "/test/reset"):
            assert client.post(url, json={}).status_code == 403
        assert client.get("/test/state").status_code == 403


def test_unknown_mutation_path(u):
    u.req(
        "preferences/size/typo", dict(value="L", consent=True), method="PUT", status=404
    )


def test_sse_ownership(u):
    rid = u.start("查我的订单")
    User("U8").req("runs/" + rid + "/events", status=404)
    assert u.wait(rid)["state"] == "COMPLETED"


def test_policy_when_only_keyword_search_is_enabled(u):
    reset(experiment="base")
    r = u.ask("退款的审核标准包括什么？")
    assert r["state"] == "COMPLETED"
    assert (
        "RV01" in r["messages"][-1]["content"]
        and "500 元" in r["messages"][-1]["content"]
    )
    assert not state()["ticket"]


def test_retract_and_pause(u):
    r = u.ask("把 O100 换一件藏青色 L 码")
    assert r["proposal"]["targetSku"] == "N-L"
    change = u.reply(r, "不要藏青色了")
    assert change["state"] == "WAIT_INPUT" and not change.get("proposal")
    u.confirm(r, status=409)
    paused = u.reply(change, "不换了")
    assert (
        paused["state"] == "WAIT_INPUT"
        and "停止任务" in paused["messages"][-1]["content"]
    )
    assert not state()["ticket"]


def test_unsigned_orders_do_not_loop_until_timeout(u):
    fault(unsigned=True)
    r = u.ask("还没签收的 O100 想退一件")
    assert r["state"] == "HUMAN"
    d = state()
    assert d["handoff"][0]["reason"] == "UNSIGNED"
    assert [
        x["details"]["tool"] for x in d["auditLog"] if x["action"] == "tool.result"
    ] == ["get_order_detail", "submit_result"]


@pytest.mark.parametrize(
    "label,sensitive",
    [
        ("手机号", "19" + "0-0000-0000"),
        ("api_key：", "demo-value-redact"),
        ("密码为", "demo-private-value"),
        ("Authorization: Basic ", "demo-personal-value"),
        ("姓名：", "示例测试人"),
        ("私人配置位置 ", "/" + "Users" + "/example/.config/service/settings"),
    ],
)
def test_mask_before_storage_and_handoff(u, label, sensitive):
    r = u.ask("转人工，" + label + sensitive + "，需要帮助")
    assert r["state"] == "HUMAN"
    for view in (
        r["messages"],
        u.req("conversations"),
        User("S1").req("work-items"),
        state()["auditLog"],
    ):
        assert sensitive not in str(view)


def test_policy_source_and_markdown_do_not_leak_contacts(u):
    author, reviewer = User("OP1"), User("OP2")
    draft = author.req("policies")["items"][0]
    marker = "support" + "@example.invalid"
    entry = author.req(
        "policies",
        {
            **draft,
            "source": "服务细则 " + marker,
            "markdown": draft["markdown"] + "\n联系 " + marker,
        },
    )
    reviewer.req("policies/" + entry["id"] + "/publish", {"reason": "条款复核"})
    assert marker not in str(u.req("policies"))
    assert marker not in str(u.ask("售后复核政策"))


def test_order_details_are_private(u):
    for path in ["orders/O300", "orders/other-id"]:
        assert u.req(path, status=404)["code"] == "NOT_FOUND"
    for identifier in ("U8", "R1", "S1", "OP1"):
        other = User(identifier)
        other.req(
            "preferences/color",
            {"value": "黑色", "consent": True},
            method="PUT",
            status=200 if identifier == "U8" else 403,
        )
    assert u.req("preferences")["items"] == []


def test_login_and_order_responses_must_not_be_cached(u):
    for path in ("sessions/current", "orders", "tickets", "preferences"):
        reply = u.http.get(path)
        assert "no-store" in reply.headers.get("Cache-Control", "")


def test_logout_ends_event_subscription(u):
    run = u.ask("查询我的订单")
    with u.http.stream("GET", "runs/" + run["id"] + "/events", timeout=4) as stream:
        frames = stream.iter_lines()
        assert next(frames) == "id:1"
        u.req("sessions/current", {}, method="DELETE")
        # Previously the streaming response kept sending heartbeats after logout.
        assert len(list(frames)) < 100
    u.req("runs/" + run["id"], status=401)


def test_duplicate_key_cannot_mutate_another_role(u):
    key = "actor-scoped-key"
    first = u.req("runs", {"text": "查询 O100"}, key=key)
    second = User("U8").req("runs", {"text": "查询 O300"}, key=key)
    assert first["runId"] != second["runId"]
    u.req("runs/" + second["runId"], status=404)
    assert u.wait(first["runId"])["state"] == "COMPLETED"
