import { test, expect, type Page } from "@playwright/test";
import { mkdir } from "node:fs/promises";
const base = process.env.API_INTERNAL_URL;
const auth = { Authorization: "Bearer " + process.env.EVAL_SECRET };
const lab = async (path: string, data?: any) => {
  if (process.env.APP_ENV !== "test") throw Error("仅允许测试库");
  const response = await fetch(base + "/test/" + path, {
    headers: { ...auth, "content-type": "application/json" },
    method: data ? "POST" : "GET",
    body: JSON.stringify(data),
  });
  expect(response.ok).toBeTruthy();
  return response.json();
};
const click = (p: Page, name: string) =>
  p.getByRole("button", { name, exact: true }).first().click();
const role = async (p: Page, id: string) => {
  await click(p, "切换身份");
  await p
    .getByRole("dialog")
    .getByRole("button")
    .filter({ hasText: id })
    .click();
  await expect(p.getByRole("dialog")).toHaveCount(0);
  await expect(p.locator(".profile")).toContainText(id);
};
const see = async (p: Page, s: string) =>
  expect(p.getByText(s, { exact: false }).first()).toBeVisible({
    timeout: 12000,
  });
const pause = async (p: Page) =>
  p.waitForTimeout(process.env.RECORD_DEMO ? 1250 : 80);
test.beforeEach(async ({ page }) => {
  await lab("reset", {});
  page.on("pageerror", (e) => console.warn(e.message));
  await page.goto("/");
  await see(page, "你好，林晓");
  await page.evaluate(async () =>
    Promise.all(Array.from(document.images).map((x) => x.decode())),
  );
});
test.afterEach(async ({ page }, info) => {
  const video = page.video();
  await page.close();
  if (video && info.status === "passed" && info.title.startsWith("demo")) {
    await mkdir("docs/demo", { recursive: true });
    await video.saveAs("docs/demo/" + info.title + ".webm");
  }
});
test("demo-exchange", async ({ page: p }) => {
  await see(p, "订单 O100");
  await p.screenshot({ path: ".local/home.png" });
  await pause(p);
  await p.getByText("申请换货", { exact: true }).click();
  await pause(p);
  await click(p, "发送");
  await see(p, "确认方案");
  await lab("faults", { stock: 0 });
  await pause(p);
  await click(p, "确认方案");
  await see(p, "是否接受");
  await pause(p);
  await p.getByRole("textbox").first().fill("换成藏青色 L 码一件");
  await click(p, "发送");
  await see(p, "藏青色 L 码");
  await expect(p.getByText("确认方案", { exact: true })).toBeVisible();
  await pause(p);
  await p
    .locator(".plan.WAIT_CONFIRM")
    .screenshot({ path: ".local/exchange.png" });
  let attempts = 0;
  await p.route("**/decisions", async (route) => {
    attempts++;
    if (attempts === 1) {
      await route.fetch();
      await route.abort("failed");
    } else await route.continue();
  });
  await click(p, "确认方案");
  await see(p, "登记寄回");
  await expect.poll(() => attempts).toBe(2);
  await p.getByPlaceholder("请输入寄回单号").fill("SF1001234567");
  await pause(p);
  await click(p, "登记寄回");
  await see(p, "签收凭证");
  await pause(p);
  const d = await lab("state");
  expect(d.ticket).toHaveLength(1);
  expect(d.stock.find((x: any) => x.sku === "N-L").onHand).toBe(2);
  expect(d.orderLine.find((x: any) => x.id === "L1").done).toBe(1);
});
test("demo-refund", async ({ page: p }) => {
  await lab("faults", { timeout: true });
  await p.getByRole("button", { name: /退货退款/ }).click();
  await pause(p);
  await click(p, "发送");
  await see(p, "确认方案");
  await pause(p);
  await click(p, "确认方案");
  await see(p, "等待审核员复核");
  await pause(p);
  await role(p, "R1");
  await p
    .getByPlaceholder("填写复核理由（必填）")
    .fill("金额与订单相符，退货明细已核对。");
  await pause(p);
  await p
    .locator(".plan.WAIT_REVIEW")
    .screenshot({ path: ".local/review.png" });
  await click(p, "同意申请");
  await see(p, "复核结果已保存");
  await role(p, "U7");
  await click(p, "我的售后");
  await p.locator(".entry").first().click();
  await p.getByPlaceholder("请输入寄回单号").fill("SF2001234567");
  await pause(p);
  await click(p, "登记寄回");
  await expect
    .poll(async () => (await lab("state")).ticket[0].state)
    .toBe("CLOSED");
  await p.getByTitle("刷新进度").click();
  await see(p, "退款凭证");
  await pause(p);
  await click(p, "关闭");
  await role(p, "OP1");
  await click(p, "任务轨迹");
  await see(p, "operation.lookup");
  await p.getByText("operation.lookup").scrollIntoViewIfNeeded();
  await pause(p);
});
test("handoff", async ({ page: p }) => {
  await click(p, "人工客服");
  await see(p, "已转交人工客服");
  await role(p, "S1");
  await click(p, "领取任务");
  await p
    .getByPlaceholder("输入处理意见或回复内容")
    .fill("请提供订单编号，我会为你核对。");
  await click(p, "回复并完成");
  await see(p, "处理结果已保存");
  await role(p, "U7");
  await p.locator(".history").first().click();
  await see(p, "我会为你核对");
});
test("mobile", async ({ page: p }) => {
  await p.setViewportSize({ width: 390, height: 844 });
  await p.screenshot({ path: ".local/mobile.png" });
  expect(await p.evaluate(() => document.documentElement.scrollWidth)).toBe(
    390,
  );
  await p.getByTitle("订单与政策").click();
  await see(p, "订单 O100");
  await p.getByText("咨询此单").first().click();
  await expect(p.getByRole("textbox")).toHaveValue(/O100/);
});

test("同一任务改口、刷新和拒绝", async ({ page: p }) => {
  await p.getByText("申请换货", { exact: true }).click();
  await click(p, "发送");
  await click(p, "修改需求");
  await p.getByRole("textbox").first().fill("改成换一件藏青色 L 码");
  await p.getByRole("textbox").first().press("Enter");
  await see(p, "第 2 版");
  await p.reload();
  await see(p, "第 2 版");
  await expect(p.locator(".plan.INVALID button")).toHaveCount(0);
  await expect(p.getByRole("button", { name: "确认方案" })).toHaveCount(1);
  p.once("dialog", (d) => d.accept("暂不换货"));
  await click(p, "拒绝");
  await see(p, "方案已拒绝");
  expect((await lab("state")).ticket).toHaveLength(0);
});
test("人工复核须说明原因并允许拒绝", async ({ page: p }) => {
  await p.getByRole("button", { name: /退货退款/ }).click();
  await click(p, "发送");
  await click(p, "确认方案");
  await see(p, "等待审核员复核");
  await role(p, "R1");
  const reject = p.getByRole("button", { name: "拒绝并转人工" });
  await expect(reject).toBeDisabled();
  await p.getByPlaceholder("填写复核理由（必填）").fill("请核对退回数量");
  await reject.press("Enter");
  await see(p, "复核结果已保存");
  await role(p, "S1");
  await see(p, "请核对退回数量");
  expect((await lab("state")).ticket).toHaveLength(0);
});
test("偏好必须授权、按用户隔离、可以删除", async ({ page: p }) => {
  await click(p, "偏好设置");
  await p.getByLabel("偏好颜色").fill("藏青色");
  await p.getByRole("button", { name: "同意并保存" }).last().click();
  await see(p, "删除");
  await click(p, "关闭");
  await role(p, "U8");
  await click(p, "偏好设置");
  await expect(p.getByLabel("偏好颜色")).toHaveValue("");
  await click(p, "关闭");
  await role(p, "U7");
  await click(p, "偏好设置");
  await expect(p.getByLabel("偏好颜色")).toHaveValue("藏青色");
  await click(p, "删除");
  await expect(p.getByLabel("偏好颜色")).toHaveValue("");
});
test("运营双人发布、切换轨迹与评测", async ({ page: p }) => {
  await role(p, "OP1");
  await click(p, "另存为新草稿");
  await see(p, "已保存草稿");
  await p.locator(".choices button").filter({ hasText: "待发布" }).click();
  await expect(
    p.getByRole("button", { name: "等待另一位运营复核" }),
  ).toBeDisabled();
  await role(p, "OP2");
  await expect(p.getByRole("button", { name: "复核并发布" })).toBeVisible();
  await p.getByPlaceholder("发布复核理由").fill("范围与条款一致");
  await click(p, "复核并发布");
  await see(p, "政策已发布");
  await lab("report", {
    name: "fixture-frozen-test / full",
    model: "fixture-v1",
    planned: 2,
    passed: 2,
  });
  await click(p, "评测对比");
  await see(p, "fixture-v1");
  await click(p, "任务轨迹");
  await see(p, "过期租约");
  await click(p, "历史案例");
  await see(p, "尚无记录");
});
test("用户撤销和超时后的快照", async ({ page: p }) => {
  await p.getByText("申请换货", { exact: true }).click();
  await click(p, "发送");
  await see(p, "确认方案");
  await lab("faults", { advance: 1800 });
  await see(p, "已超过确认时限");
  await expect(p.getByRole("button", { name: "确认方案" })).toHaveCount(0);
  await click(p, "停止任务");
  await expect(p.locator(".progress .badge")).toHaveText("已撤销");
});
test("订单关联、政策弹窗与退出", async ({ page: p }) => {
  await click(p, "全部");
  await see(p, "PiDesk 服饰售后服务细则");
  await p.keyboard.press("Escape");
  await click(p, "关联订单");
  await p.getByRole("dialog").getByText("咨询此单").last().click();
  await expect(p.getByRole("textbox")).toHaveValue(/O200/);
  await click(p, "切换身份");
  await click(p, "退出登录");
  await p.reload();
  await see(p, "选择账号");
  await expect(p.locator(".order")).toHaveCount(0);
});

test("快捷办理只关联当前消费者的订单", async ({ page: p }) => {
  await role(p, "U8");
  await see(p, "订单 O300");
  await p.getByRole("button", { name: /退货退款/ }).click();
  await expect(p.getByRole("textbox")).toHaveValue(/O300/);
  await expect(p.getByRole("textbox")).not.toHaveValue(/O200/);
  await click(p, "发送");
  await see(p, "确认方案");
  expect((await lab("state")).proposal[0].snapshot.orderId).toBe("O300");
});

test("订单加载完成前不能误填默认商品", async ({ page: p }) => {
  let resume!: () => void;
  const gate = new Promise<void>((ok) => {
    resume = ok;
  });
  await p.route("**/api/v1/orders?*", async (route) => {
    await gate;
    await route.continue();
  });
  await p.reload({ waitUntil: "domcontentloaded" });
  const action = p.getByRole("button", { name: /申请换货/ });
  try {
    await expect(action).toBeDisabled();
  } finally {
    resume();
  }
  await expect(action).toBeEnabled();
  await action.click();
  await expect(p.getByRole("textbox")).toHaveValue(/O100/);
});
