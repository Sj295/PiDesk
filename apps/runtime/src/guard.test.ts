import { describe, expect, test } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Meter, charge } from "./billing";
import {
  choices,
  optionsForColor,
  statedQuantity,
  allowedLines,
  requestedSize,
  providerTools,
  groundedQuestion,
} from "./tool-options";
import { bindDecision } from "./decision";
import { type Claim, skillFor } from "./runtime";

const order = {
  lineId: "L15",
  orderId: "O512",
  product: "纯棉圆领 T 恤",
  sku: "B-M",
  color: "黑色",
  bought: 2,
  signedAt: "2026-12-25",
};
const base = {
  get_order_detail: { items: [order], ref: "line" },
  search_policy: {
    items: [{ action: "EXCHANGE", clauseId: "EX07", version: 3 }],
    ref: "rule",
  },
};
const plan = {
  lineId: order.lineId,
  action: "EXCHANGE",
  quantity: 1,
  targetSku: "B-L",
  clauseId: "EX07",
  policyVersion: 3,
  previewRef: "p",
  ref: "quote",
};
const variants = [
  { sku: "B-L", size: "L", color: "黑色", available: 0 },
  { sku: "N-L", size: "L", color: "藏青色", available: 5 },
];
const claim = (...texts: string[]) =>
  ({
    messages: texts.map((content, i) => ({
      sender: "USER",
      content,
      seq: i + 1,
    })),
    preferences: [{ key: "color", value: "藏青色" }],
  }) as Claim;
const permissions = [
  "search_orders",
  "get_order_detail",
  "search_policy",
  "check_inventory",
  "preview_action",
  "get_ticket",
  "submit_result",
];

describe("许可范围和事实绑定", () => {
  test("不能以偏好授权改色", () => {
    const c = claim("换一件 L 码，没货问我");
    const facts = { ...base, check_inventory: { items: variants } };
    const next = choices(c, facts, permissions);
    expect(next.map((x) => x.name)).toEqual(["submit_result"]);
    expect(next[0].parameters.properties.kind.enum).toEqual(["ASK"]);
    expect(groundedQuestion(c, facts, "")).toContain("藏青");
    const changed = choices(
      claim("换一件 L 码", "同意藏青色"),
      facts,
      permissions,
    );
    expect(
      changed.find((x) => x.name === "preview_action")?.parameters.properties
        .targetSku.enum,
    ).toEqual(["N-L"]);
  });
  test.each([
    "只换一件，先问我，藏青也不行",
    "不要藏青色",
    "不接受藏青色",
    "有没有藏青色？",
  ])("未明确选择时不改变颜色 %s", (text) => {
    expect(
      optionsForColor(claim(text), order, variants).map((x) => x.sku),
    ).toEqual(["B-L"]);
  });
  test("数量修改不得遗忘颜色或尺码", () => {
    const c = claim("黑色换成一件藏青色 L 码", "改为两件");
    expect(statedQuantity(c, 2)).toBe(2);
    expect(requestedSize(c)).toBe("L");
    expect(optionsForColor(c, order, variants)[0].sku).toBe("N-L");
  });
  test("购入数与申请数不能混用", () => {
    expect(statedQuantity(claim("我买了两件，想换货"), 2)).toBeUndefined();
    expect(statedQuantity(claim("原订单两件，只换一件，其他别动"), 2)).toBe(1);
    expect(statedQuantity(claim("全部退货"), 2)).toBe(2);
  });
  test("查单和政策咨询不要求试算", () => {
    expect(skillFor(claim("列一下我买过的尺码")).tools).not.toContain(
      "preview_action",
    );
    expect(
      choices(claim("退货时限怎么规定"), {}, permissions).map((t) => t.name),
    ).toEqual(["search_policy"]);
  });
  test("相似商品保留所有匹配的订单", () => {
    const c = claim("需要换黑色 T 恤一件");
    const f = {
      search_orders: {
        items: [order, { ...order, orderId: "O618", lineId: "L18" }],
      },
    };
    expect(allowedLines(c, f)).toHaveLength(2);
    expect(groundedQuestion(c, f, "")).toContain("O618");
  });
  test("最新明确改口覆盖旧动作", () => {
    expect(
      skillFor(claim("想换件外套", "还是退一件，不换了")).tools,
    ).not.toContain("check_inventory");
    expect(skillFor(claim("退一件", "不退了，换成大码")).tools).toContain(
      "check_inventory",
    );
  });
  test("未知订单不可恢复为全量查询", () => {
    const c = claim("查订单 O900");
    expect(
      choices(c, { get_order_detail: { error: "NOT_FOUND" } }, permissions)[0]
        .parameters.properties.kind.enum,
    ).toEqual(["ASK"]);
  });
  test("只绑定已验证版本和对象的引用", () => {
    const d = { kind: "PROPOSE" };
    expect(() => bindDecision(d, base)).toThrow();
    expect(() =>
      bindDecision(d, {
        ...base,
        preview_action: { ...plan, policyVersion: 4 },
      }),
    ).toThrow();
    expect(() =>
      bindDecision({ ...d, amount: 1 }, { ...base, preview_action: plan }),
    ).toThrow();
    const result = bindDecision(d, { ...base, preview_action: plan });
    expect(result.evidence).toEqual(["line", "rule", "quote"]);
    expect(result.previewRef).toBe("p");
    expect(result.quantity).toBe(1);
  });
  test("每个模型请求只注册一次同名工具", () => {
    const list = providerTools(choices(claim("我想查一查"), {}, permissions));
    expect(new Set(list.map((x) => x.function.name)).size).toBe(list.length);
  });
});

describe("并发预算", () => {
  const r = { input: 1, output: 4, cache: 0.02 };
  test("缓存单独计价", () =>
    expect(
      charge(
        { input: 1000000, cacheRead: 1000000, cacheWrite: 0, output: 1000000 },
        r,
      ),
    ).toBeCloseTo(5.02));
  test("缓存写入按输入计费，读取使用独立单价", () => {
    const usage = { input: 0, cacheRead: 0, cacheWrite: 1_000_000, output: 0 };
    const prices = { input: 2, output: 8, cache: 0.04 };
    expect(charge(usage, prices)).toBe(2);
    expect(charge({ ...usage, cacheRead: 1_000_000 }, prices)).toBeCloseTo(2.04);
  });
  test("在途调用先占额度，丢失结果不能释放，重启后沿用账本", () => {
    const path = join(mkdtempSync(join(tmpdir(), "pidesk-budget-")), "ledger");
    const m = new Meter(0.05, path, r);
    const settle = m.reserve("task", "test");
    expect(() => m.reserve("task", "test")).toThrow("COST_LIMIT");
    const usage = {
      input: 100,
      cacheRead: 0,
      cacheWrite: 0,
      output: 10,
      totalTokens: 110,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    };
    settle(usage);
    expect(() => settle(usage)).toThrow();
    m.reserve("task", "test");
    const resumed = new Meter(0.05, path, r);
    expect(resumed.spent).toBeCloseTo(0.03694, 6);
    expect(() => resumed.reserve("task", "test")).toThrow();
  });
});

test("撤回先前的改色选择后不能沿用旧颜色", () => {
  const c = claim("换一件藏青色 L 码", "不要藏青色了");
  expect(
    optionsForColor(c, order, variants).some((x) => x.color === "藏青色"),
  ).toBe(false);
});
test("用户说先别办理时只能追问，不能从旧请求继续试算", () => {
  const c = claim("O512 换一件 L 码", "不换了");
  const options = choices(c, base, permissions);
  expect(options.map((x) => x.parameters.properties.kind?.enum?.[0])).toEqual([
    "ASK",
  ]);
});
test("不能把十二件截成两件或把负数当成正数", () => {
  expect(statedQuantity(claim("退十二件"), 2)).toBe(12);
  for (const text of ["退-1件", "退1.5件", "退零件", "退-2件"])
    expect(statedQuantity(claim(text), 2)).toBeUndefined();
});

test("同一条消息的两个订单号先查本人列表，不用最后一个覆盖", async () => {
  const { next } = await import("./fixture");
  const c = claim("想把 O512 和 O618 都退一下");
  expect(next(c, {})).toEqual({ name: "search_orders", arguments: {} });
  const options = choices(c, {}, permissions);
  expect(options.map((x) => x.name)).toContain("search_orders");
  expect(options.map((x) => x.name)).not.toContain("get_order_detail");
});
