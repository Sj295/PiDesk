import type { components } from "./contract";
export type Proposal = components["schemas"]["Proposal"];
export type Row = Record<string, any>;
export type Session = components["schemas"]["Session"];
export const roles = [
  ["U7", "林晓", "消费者"],
  ["U8", "陈宇", "消费者"],
  ["S1", "许宁", "客服"],
  ["S2", "秦远", "客服"],
  ["R1", "周明", "审核员"],
  ["OP1", "苏琪", "运营"],
  ["OP2", "顾晨", "运营复核"],
];
export const label: Record<string, string> = {
  QUEUED: "等待处理",
  RUNNING: "核对中",
  WAIT_INPUT: "待补充",
  WAIT_CONFIRM: "待确认",
  WAIT_REVIEW: "待复核",
  HUMAN: "人工处理中",
  COMPLETED: "已处理",
  CANCELLED: "已撤销",
  FAILED: "待核查",
  WAIT_RETURN: "待寄回",
  IN_TRANSIT: "寄回运输中",
  INSPECTING: "仓库验收中",
  SENDING: "待补发",
  SHIPPED: "已补发",
  REFUNDING: "退款核对中",
  CLOSED: "已完成",
  ATTENTION: "异常待处理",
  INVALID: "已失效",
  REJECTED: "已拒绝",
  ACCEPTED: "已受理",
  PUBLISHED: "生效中",
  ARCHIVED: "已归档",
  DRAFT: "待发布",
};
export const tools: Record<string, string> = {
  search_orders: "查询订单",
  get_order_detail: "核对商品明细",
  search_policy: "查阅售后政策",
  check_inventory: "核对实时库存",
  preview_action: "试算售后方案",
  get_ticket: "查询售后进度",
  submit_result: "提交方案",
};
export const price = (n: number) => "¥" + (n / 100).toFixed(2);
export const date = (t?: string, time = false) =>
  t
    ? new Date(t).toLocaleString("zh-CN", {
        timeZone: "Asia/Shanghai",
        month: "2-digit",
        day: "2-digit",
        ...(time ? { hour: "2-digit", minute: "2-digit", hour12: false } : {}),
      })
    : "—";
export const photo = (sku: string) =>
  sku?.startsWith("J") ? "/jacket.webp" : "/tee.webp";
let csrf = "";
export class HttpError extends Error {
  constructor(
    public status: number,
    msg: string,
    public code: string,
  ) {
    super(msg);
  }
}
export async function api(
  path: string,
  data?: Row,
  key: string = crypto.randomUUID(),
  method = data ? "POST" : "GET",
) {
  const res = await fetch("/api/v1/" + path, {
    method,
    headers: data
      ? {
          "Content-Type": "application/json",
          "X-CSRF-Token": csrf,
          "Idempotency-Key": key,
        }
      : {},
    body: data ? JSON.stringify(data) : undefined,
    signal: AbortSignal.timeout(11000),
  });
  const value = await res.json();
  if (!res.ok) {
    if (res.status === 401 && path !== "sessions/current")
      window.dispatchEvent(new Event("expired"));
    throw new HttpError(res.status, value.message || "请稍后再试", value.code);
  }
  if (value.csrf) csrf = value.csrf;
  return value;
}
export async function list(path: string) {
  let out: Row[] = [],
    next = "";
  do {
    const data = await api(
      path +
        (path.includes("?") ? "&" : "?") +
        "limit=100&cursor=" +
        (next || 0),
    );
    out = out.concat(data.items);
    next = data.nextCursor;
  } while (next);
  return out;
}
export const terminal = (s: string) => ["COMPLETED", "CANCELLED"].includes(s);
