from client import *
import json
from pathlib import Path

assert os.getenv("MODEL_MODE") == "live"
reset()
u = User()
try:
    r = revised(u)
    tid = retry20(u, r)
    u.ship(tid)
    assert u.closed(tid)["state"] == "CLOSED"
    print("C02/C03 passed")
    r = u.ask("帮我退货，订单 O200 的夹克，退一件。")
    assert r["state"] == "WAIT_CONFIRM", r["messages"]
    assert u.confirm(r)["state"] == "WAIT_REVIEW"
    tid = User("R1").confirm(r, stage="REVIEW")["ticketId"]
    fault(timeout=True)
    u.ship(tid)
    assert u.closed(tid)["receipt"]
    assert (
        len([x for x in state()["sim"]["ledger"] if x["payload"]["kind"] == "REFUND"])
        == 1
    )
    print("C09 passed")
finally:
    d = state()
    print(
        [
            (x["action"], x["details"].get("tool"), x["details"].get("error"))
            for x in d["auditLog"]
            if x["actor"] == "worker"
        ]
    )
    Path("evals/reports/live-trace.json").write_text(
        json.dumps(
            {
                "model": os.environ["MODEL_PRIMARY"],
                "runs": d["runs"],
                "events": [x for x in d["auditLog"] if x["actor"] == "worker"],
                "tickets": d["ticket"],
            },
            indent=2,
            ensure_ascii=False,
        )
    )
