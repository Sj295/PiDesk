"""20 concurrent, independent synthetic browser sessions. Only for the disposable evaluation database."""

import os, time, platform, json, statistics, threading
from pathlib import Path
from client import User, reset, timings, ThreadPoolExecutor, raw

assert os.environ.get("APP_ENV") == "eval" and os.environ["MODEL_MODE"] == "fixture"
duration = int(os.getenv("LOAD_SECONDS", "600"))
reset()
start = time.monotonic()
errors = []
barrier = threading.Barrier(20)


def task(i):
    u = User("U7" if i % 2 else "U8")
    count = 0
    barrier.wait()
    while time.monotonic() - start < duration:
        tick = time.monotonic()
        try:
            u.req("orders")
            rid = u.start("查询我的订单" if count % 2 else "退货政策是什么？")
            assert u.wait(rid)["state"] == "COMPLETED"
            count += 1
        except Exception as e:
            errors.append(str(e)[:180])
        time.sleep(
            max(
                0,
                min(
                    6 - (time.monotonic() - tick), duration - (time.monotonic() - start)
                ),
            )
        )
    return count


with ThreadPoolExecutor(20) as pool:
    completed = sum(pool.map(task, range(20)))
q = statistics.quantiles(timings, n=100)
report = dict(
    env="eval",
    model="fixture-v1",
    accounts=2,
    initialOrders=3,
    sessions=20,
    seconds=round(time.monotonic() - start, 2),
    platform=platform.platform(),
    cpuCount=os.cpu_count(),
    completed=completed,
    requests=len(timings),
    errors=len(errors),
    examples=errors[:4],
    p95ms=round(q[94], 2),
    p50ms=round(q[49], 2),
)
Path("evals/reports/load.json").write_text(
    json.dumps(report, indent=2, ensure_ascii=False)
)
print(report)
