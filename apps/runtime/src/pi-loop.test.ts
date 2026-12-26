// Exercise the installed Pi Agent. Only network boundaries are replaced here.
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import schema from "../../../contracts/schemas/tools.json";
import { run, type Claim } from "./runtime";
const io = vi.hoisted(() => {
  process.env.APP_ENV = "test";
  process.env.MODEL_MODE = "live";
  process.env.API_INTERNAL_URL = "http://127.0.0.1:1";
  process.env.MCP_URL = "http://127.0.0.1:1/mcp";
  return {
    request: vi.fn(),
    call: vi.fn(),
    close: vi.fn(async () => {}),
    send: vi.fn(),
  };
});
vi.mock("./model", async (original) => ({
  ...(await original<typeof import("./model")>()),
  live: (...args: unknown[]) => ({ result: () => io.request(...args) }),
}));
vi.mock("@earendil-works/pi-mcp", () => ({
  StreamableHttpTransport: class {},
  McpClient: class {
    async connect() {}
    async listTools() {
      return Object.entries(schema).map(([name, inputSchema]) => ({
        name,
        inputSchema,
      }));
    }
    callTool = io.call;
    close = io.close;
  },
}));
const claim = (
  text = "查询我的订单 O100",
  extra: Partial<Claim> = {},
): Claim => ({
  id: "r",
  worker: "w",
  epoch: 2,
  intentRev: 1,
  leaseToken: "opaque",
  tools: Object.keys(schema),
  experiment: "full",
  budget: {},
  memory: {},
  messages: [{ sender: "USER", seq: 1, content: text }],
  preferences: [],
  cases: [],
  ...extra,
});
let serial = 0;
function call(name: string, args: Record<string, any> = {}) {
  return {
    type: "toolCall" as const,
    name,
    arguments: args,
    id: "tc" + ++serial,
  };
}
const lookup = () => call("get_order_detail", { orderId: "O100" });
const answer = () => call("submit_result", { kind: "ANSWER" });
function turn(...calls: ReturnType<typeof call>[]): AssistantMessage {
  return {
    role: "assistant",
    content: calls,
    provider: "stub",
    api: "openai-completions",
    model: "provider-stub",
    timestamp: Date.now(),
    stopReason: "toolUse",
    usage: {
      input: 30,
      output: 10,
      totalTokens: 40,
      cacheRead: 0,
      cacheWrite: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
  };
}
const log: Array<{ op: string; body: any }> = [];
function sent(op: string) {
  return log.filter((x) => x.op === op).map((x) => x.body);
}
const decision = () => sent("finish")[0]?.decision;
const ok = () => Response.json({ ok: true });
beforeEach(() => {
  log.length = 0;
  vi.clearAllMocks();
  io.request.mockReset().mockImplementation(async () => {
    throw Error("UNEXPECTED_TURN");
  });
  io.call.mockReset().mockResolvedValue({
    content: [
      {
        type: "text",
        text: JSON.stringify({
          items: [{ orderId: "O100", lineId: "L1" }],
          ref: "order:1",
        }),
      },
    ],
  });
  io.send.mockReset().mockImplementation(ok);
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const event = {
      op: url.split("/").at(-1)!,
      body: JSON.parse(String(init.body)),
    };
    log.push(event);
    return io.send(event);
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
test("真实 Pi 完成单次决策后不再推理，检查点无原始推理或凭据", async () => {
  const first = turn(lookup());
  first.content.unshift({ type: "thinking", thinking: "PRIVATE_TEST" });
  io.request.mockResolvedValueOnce(first).mockResolvedValueOnce(turn(answer()));
  await run(claim());
  expect(io.request).toHaveBeenCalledTimes(2);
  expect(io.call).toHaveBeenCalledTimes(1);
  expect(sent("finish")).toHaveLength(1);
  expect(decision()).toMatchObject({ kind: "ANSWER", evidence: ["order:1"] });
  expect(
    JSON.stringify(
      sent("checkpoints").map(({ pairs, memory }: any) => ({ pairs, memory })),
    ),
  ).not.toMatch(/PRIVATE_TEST|opaque/);
  expect(io.close).toHaveBeenCalledOnce();
});
test("混合批次只能执行查询，后续单独提交方可生效", async () => {
  io.request
    .mockResolvedValueOnce(turn(lookup(), answer()))
    .mockResolvedValueOnce(turn(answer()));
  await run(claim());
  expect(
    sent("events")
      .filter((x) => x.type === "tool.result")
      .map((x) => !!x.error),
  ).toEqual([false, true, false]);
  expect(decision()?.kind).toBe("ANSWER");
  expect(sent("finish")).toHaveLength(1);
});
test("被截断的工具参数即使能解析也绝不执行", async () => {
  io.request
    .mockResolvedValueOnce({ ...turn(lookup()), stopReason: "length" })
    .mockResolvedValueOnce(turn(lookup()))
    .mockResolvedValueOnce(turn(answer()));
  await run(claim());
  expect(io.call).toHaveBeenCalledTimes(1);
  expect(sent("checkpoints").at(-1).budget.calls).toBe(3);
  expect(decision()?.kind).toBe("ANSWER");
});
test.each([call("not_registered"), call("get_order_detail", {})])(
  "第20次尝试在 Pi 预校验失败时仍耗尽工具预算 %j",
  async (tool) => {
    io.request
      .mockResolvedValueOnce(turn(tool))
      .mockResolvedValueOnce(turn(lookup()));
    await run(claim(undefined, { budget: { calls: 19 } }));
    expect(io.request).toHaveBeenCalledTimes(1);
    expect(io.call).not.toHaveBeenCalled();
    expect(sent("checkpoints").at(-1).budget.calls).toBe(20);
    expect(decision()).toMatchObject({ kind: "HANDOFF", reason: "BUDGET" });
  },
);
test("第20次合法调用允许提交", async () => {
  io.request
    .mockResolvedValueOnce(turn(lookup()))
    .mockResolvedValueOnce(turn(answer()));
  await run(claim(undefined, { budget: { calls: 18 } }));
  expect(decision()?.kind).toBe("ANSWER");
});
test("本轮工具收窄为无参数查单时，额外筛选条件不能下发", async () => {
  io.request
    .mockResolvedValueOnce(
      turn(call("search_orders", { keyword: "猜测的商品" })),
    )
    .mockResolvedValueOnce(turn(call("search_orders")))
    .mockResolvedValueOnce(turn(answer()));
  await run(claim("查一下我的订单"));
  expect(io.call).toHaveBeenCalledTimes(1);
  expect(io.call.mock.calls[0][1]).toEqual({});
});
test("模型预算错误经 Pi 生命周期后仍能归因，禁止泄露底层异常", async () => {
  io.request.mockRejectedValueOnce(Error("COST_LIMIT"));
  await run(claim());
  expect(decision()).toMatchObject({ kind: "HANDOFF", reason: "COST_LIMIT" });
  expect(sent("events").some((x) => x.error === "COST_LIMIT")).toBe(true);
});
test("服务商异常文本不会写入审计或交接单", async () => {
  io.request.mockRejectedValueOnce(
    Error("provider internal text EMAIL_SECRET"),
  );
  await run(claim());
  expect(JSON.stringify(log)).not.toContain("EMAIL_SECRET");
  expect(decision()?.kind).toBe("HANDOFF");
});
test("候选已生成但最后检查点失败时，不得把旧决定当成成功", async () => {
  io.request
    .mockResolvedValueOnce(turn(lookup()))
    .mockResolvedValueOnce(turn(answer()));
  io.send.mockImplementation(({ op, body }) =>
    op === "checkpoints" && body.budget.calls === 2
      ? Response.json({ code: "UNAVAILABLE" }, { status: 503 })
      : ok(),
  );
  await run(claim());
  expect(sent("finish").some((x) => x.decision.kind === "ANSWER")).toBe(false);
  expect(decision()).toMatchObject({
    kind: "HANDOFF",
    reason: "CHECKPOINT_FAILED",
  });
});
test("失效租约拒绝执行和结果提交", async () => {
  io.request.mockResolvedValueOnce(turn(lookup()));
  io.send.mockImplementation(({ op }) =>
    op === "heartbeat"
      ? Response.json({ code: "STALE_LEASE" }, { status: 409 })
      : ok(),
  );
  await run(claim());
  expect(io.call).not.toHaveBeenCalled();
  expect(sent("finish")).toEqual([]);
});
test("模拟 finish 响应丢失，只能用同一 submissionId 重投一次", async () => {
  io.request
    .mockResolvedValueOnce(turn(lookup()))
    .mockResolvedValueOnce(turn(answer()));
  io.send.mockImplementation(({ op }) => {
    if (op === "finish" && sent("finish").length === 1) throw Error("lost");
    return ok();
  });
  await run(claim());
  expect(sent("finish")).toHaveLength(2);
  expect(sent("finish")[0]).toEqual(sent("finish")[1]);
});
test("恢复时用尽的预算不能被重置", async () => {
  await run(claim(undefined, { budget: { rounds: 8, calls: 3 } }));
  expect(io.request).not.toHaveBeenCalled();
  expect(decision()).toMatchObject({ kind: "HANDOFF", reason: "BUDGET" });
});
test("重试前重新预留输出额度", async () => {
  io.request.mockResolvedValueOnce({
    ...turn(),
    stopReason: "error",
    errorMessage: "rate limit",
    usage: { ...turn().usage, input: 30000, totalTokens: 30010 },
  });
  await run(claim());
  expect(io.request).toHaveBeenCalledTimes(1);
  expect(decision()?.reason).toBe("BUDGET");
});
test("模型请求前已写入本轮预留，回收时可知已发起过请求", async () => {
  io.request
    .mockResolvedValueOnce(turn(lookup()))
    .mockResolvedValueOnce(turn(answer()));
  await run(claim());
  const first = sent("checkpoints")[0];
  expect(first.budget.rounds).toBe(1);
  expect(first.budget.tokens).toBeGreaterThanOrEqual(1200);
  expect(sent("checkpoints").at(-1).budget.tokens).toBe(80);
});

test("响应丢失且重试也超时，不能再发一个不同的 HANDOFF", async () => {
  io.request
    .mockResolvedValueOnce(turn(lookup()))
    .mockResolvedValueOnce(turn(answer()));
  io.send.mockImplementation(({ op }) => {
    if (op === "finish") throw Error("transport timeout");
    return ok();
  });
  await run(claim());
  expect(sent("finish")).toHaveLength(2);
  expect(sent("finish")[0]).toEqual(sent("finish")[1]);
});
test("心跳失效会中断正在等待的模型，不能写旧任务", async () => {
  vi.useFakeTimers();
  let observed = false;
  io.request.mockImplementationOnce(
    (_model, _ctx, { signal }) =>
      new Promise((_, reject) => {
        signal.addEventListener(
          "abort",
          () => {
            observed = true;
            reject(Error("aborted"));
          },
          { once: true },
        );
      }),
  );
  io.send.mockImplementation(({ op }) =>
    op === "heartbeat"
      ? Response.json({ code: "STALE_LEASE" }, { status: 409 })
      : ok(),
  );
  const pending = run(claim());
  await vi.advanceTimersByTimeAsync(15010);
  await pending;
  expect(observed).toBe(true);
  expect(sent("finish")).toHaveLength(0);
  expect(vi.getTimerCount()).toBe(0);
});
test("截止时间到达后不接受最后一刻生成的答复", async () => {
  vi.useFakeTimers();
  io.request
    .mockResolvedValueOnce(turn(lookup()))
    .mockImplementationOnce(async () => {
      vi.setSystemTime(Date.now() + 91000);
      return turn(answer());
    });
  await run(claim());
  expect(decision()).toMatchObject({ kind: "HANDOFF", reason: "BUDGET" });
});
test("provider 切换时工具集、意图和证据保持不变", async () => {
  vi.stubEnv("MODEL_FALLBACK", "secondary");
  vi.useFakeTimers();
  const failure = {
    ...turn(),
    stopReason: "error",
    errorMessage: "temporarily unavailable",
  };
  io.request
    .mockResolvedValueOnce(failure)
    .mockResolvedValueOnce(failure)
    .mockResolvedValueOnce(failure)
    .mockResolvedValueOnce(turn(lookup()))
    .mockResolvedValueOnce(turn(answer()));
  const work = run(claim());
  await vi.advanceTimersByTimeAsync(2500);
  await work;
  expect(io.request.mock.calls[3][0]).toEqual("secondary");
  expect(io.request.mock.calls[3][3]).toEqual(io.request.mock.calls[0][3]);
  expect(decision().kind).toBe("ANSWER");
  expect(sent("events").filter((e) => e.type === "model.switch")).toHaveLength(
    1,
  );
});
test("两个用户同时执行时没有共享会话或证据", async () => {
  const ids = ["O100", "O300"];
  io.request.mockImplementation(async (_id, { messages }) => {
    const oid = JSON.stringify(
      messages.find((m: any) => m.role === "user"),
    ).includes("O100")
      ? "O100"
      : "O300";
    return messages.some((m: any) => m.role === "toolResult")
      ? turn(answer())
      : turn(call("get_order_detail", { orderId: oid }));
  });
  io.call.mockImplementation(async (_tool, { orderId }) => ({
    content: [
      {
        type: "text",
        text: JSON.stringify({ items: [{ orderId }], ref: "own:" + orderId }),
      },
    ],
  }));
  await Promise.all(
    ids.map((order) =>
      run(
        claim("查询我的订单 " + order, {
          id: order,
          leaseToken: "lease:" + order,
        }),
      ),
    ),
  );
  expect(sent("finish")).toHaveLength(2);
  for (const m of sent("finish"))
    expect(m.decision.evidence).toEqual([
      m.leaseToken.replace("lease:", "own:"),
    ]);
});
