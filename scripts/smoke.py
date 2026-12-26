"""Same-origin entry point smoke test. Only send synthetic chat requests in fixture mode."""

import httpx, os, time, uuid

port = int(os.environ["WEB_PORT"])
base = f"http://127.0.0.1:{port}"
c = httpx.Client(base_url=base + "/api/v1/", trust_env=False, timeout=12)
session = c.post("sessions", json={"userId": "U7"}).json()
assert session["env"] == os.environ["APP_ENV"]
assert session["mode"] == os.environ["MODEL_MODE"]
print(
    port,
    session["env"],
    session["mode"],
    session["model"],
    len(c.get("orders").json()["items"]),
)
if session["mode"] == "fixture":
    res = c.post(
        "runs",
        json={"text": "O100 换一件 L 码"},
        headers={
            "Idempotency-Key": str(uuid.uuid4()),
            "X-CSRF-Token": session["csrf"],
            "Origin": base,
        },
    )
    assert res.status_code == 202, res.text
    for i in range(100):
        run = c.get("runs/" + res.json()["runId"]).json()
        if run["state"] not in ("RUNNING", "QUEUED"):
            break
        time.sleep(0.25)
    print("demo", run["state"], run.get("proposal", {}).get("targetSku"))
    assert run["state"] == "WAIT_CONFIRM"
for path in ["/mcp", "/test/state", "/internal/runs/claim", "/actuator/health"]:
    assert c.get(base + path).status_code == 404, path
print("只公开同源 Web 与业务 API")
