"""Before model evaluation, check for cross-database resets, including payment ledgers."""

import os
from concurrent.futures import ThreadPoolExecutor
from client import context, reset, state, find, User
from scenario import two


def prepare(i):
    context.lane = i
    reset(stock=i + 1, pause=True)
    assert len(User().req("orders")["items"]) == 2
    return User().start(f"隔离验证-{i}")


def check(i):
    context.lane = i
    d = state()
    assert find(d["stock"], "sku", "B-L")["onHand"] == i + 1
    assert [x["id"] for x in d["runs"]] == [ids[i]]
    assert not d["sim"]["ledger"]

    def login_and_read():
        return User().req("runs/" + ids[i])["id"]

    assert two(login_and_read, login_and_read) == [ids[i], ids[i]]
    return len(d["runs"])


if __name__ == "__main__":
    assert os.environ["APP_ENV"] == "eval"
    n = int(os.environ["EVAL_LANES"])
    with ThreadPoolExecutor(n) as pool:
        ids = list(pool.map(prepare, range(n)))
        assert len(set(ids)) == n
        assert sum(pool.map(check, range(n))) == n
        context.lane = 0
        reset()
        assert list(pool.map(check, range(1, n))) == [1] * (n - 1)
        for i in range(n):
            context.lane = i
            reset()
    print(f"已验证 {n} 条通道独立建任务、查询和重置")
