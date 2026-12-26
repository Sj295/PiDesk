"""Real Worker/JVM/DB integration with a deterministic provider, test environment only."""

import json
import os
import signal
import subprocess
import uuid
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pytest

from client import User, fault, raw, reset, state, wait_for

pytestmark = pytest.mark.skipif(
    os.getenv("APP_ENV") != "test" or os.getenv("MODEL_MODE") != "fixture",
    reason="requires the isolated test API and fixture worker",
)
ROOT = Path(__file__).resolve().parents[1]


@pytest.fixture
def paused():
    reset(pause=True)
    try:
        yield User()
    finally:
        fault(pause=False)


def claim():
    job = raw("/internal/runs/claim", {"worker": "probe"}, worker=True)
    return job, {k: job[k] for k in ("worker", "epoch", "intentRev", "leaseToken")}


def test_worker_process_loss_after_preview(paused):
    rid = paused.start("O100 换一件黑色 L 码")
    job, auth = claim()
    assert job["id"] == rid
    # Keep the same Pi Agent, MCP transport and Java transactions as the application.
    # Hold only the return from the already-acknowledged checkpoint to eliminate a timing race.
    worker = """
      import {readFileSync} from "node:fs";
      const job=JSON.parse(readFileSync(0,'utf8'));
      const actual=globalThis.fetch;
      globalThis.fetch=async(url,init)=>{
        const response=await actual(url,init);
        if(String(url).endsWith("/checkpoints") && response.ok &&
             JSON.parse(init.body).pairs.at(-1)?.name==="preview_action"){
          await new Promise(()=>{});
        }
        return response;
      };
      const {run}=await import('./apps/runtime/src/runtime.ts');
      await run(job);
    """
    env = {
        k: os.environ[k]
        for k in (
            "APP_ENV",
            "API_INTERNAL_URL",
            "MCP_URL",
            "MODEL_MODE",
            "MODEL_PRIMARY",
            "WORKER_SECRET",
            "PATH",
            "HOME",
        )
    }
    with subprocess.Popen(
        ["node", "--import", "tsx", "--input-type=module", "-e", worker],
        cwd=ROOT,
        env=env,
        stdin=subprocess.PIPE,
    ) as child:
        try:
            child.stdin.write(json.dumps(job).encode())
            child.stdin.close()
            snapshot = wait_for(
                state,
                lambda d: any(
                    cp["snapshot"].get("memory", {}).get("targetSku") == "B-L"
                    for cp in d["runCheckpoint"]
                ),
            )
            assert not snapshot["ticket"] and not snapshot["proposal"]
            assert child.poll() is None
        finally:
            child.kill()
            child.wait(timeout=5)
        assert child.returncode == -signal.SIGKILL
    fault(stock=0, expireLease=rid)
    raw("/internal/runs/" + rid + "/heartbeat", auth, worker=True, status=409)
    fault(pause=False)
    r = paused.wait(rid)
    assert r["state"] == "WAIT_INPUT" and "藏青" in r["messages"][-1]["content"]
    d = state()
    checkpoints = sorted(d["runCheckpoint"], key=lambda x: x["epoch"])
    assert [x["epoch"] for x in checkpoints] == [1, 2]
    assert [x["snapshot"]["budget"]["calls"] for x in checkpoints] == [4, 8]
    assert sum(x["action"] == "check_inventory" for x in d["auditLog"]) == 2
    assert (
        not d["ticket"] and not d["proposal"] and not any(x["held"] for x in d["stock"])
    )


def test_concurrent_worker_finish_is_replayable(paused):
    rid = paused.start("需要补充订单")
    _, auth = claim()
    body = dict(
        auth,
        submissionId=str(uuid.uuid4()),
        decision=dict(kind="ASK", missing=["orderId"], text="请补充订单号"),
    )
    path = "/internal/runs/" + rid + "/finish"
    with ThreadPoolExecutor(8) as pool:
        answers = list(pool.map(lambda _: raw(path, body, worker=True), range(8)))
    assert all(x == answers[0] for x in answers)
    assert answers[0]["state"] == "WAIT_INPUT"
    assert len(paused.wait(rid)["messages"]) == 2
    body["decision"]["text"] = "其他内容"
    raw(path, body, worker=True, status=409)
