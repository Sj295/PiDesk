import {
  latestOrder,
  allowedLines,
  pausedIntent,
  statedQuantity,
  requestedSize,
  optionsForColor,
} from "./tool-options";
import {
  createAssistantMessageEventStream,
  type AssistantMessage,
} from "@earendil-works/pi-ai";
import type { Claim, Facts } from "./runtime";
import { randomUUID } from "node:crypto";

export function next(claim: Claim, facts: Facts) {
  const text = claim.messages
    .filter((x) => x.sender === "USER")
    .map((x) => x.content)
    .join(" ")
    .replaceAll(" ", "");
  const current = claim.messages
    .filter((x) => x.sender === "USER")
    .at(-1)!.content;
  const call = (name: string, args: Record<string, any>) => ({
    name,
    arguments: args,
  });
  const submit = (kind: string, params: object = {}) =>
    call("submit_result", { kind, ...params });
  const ask = (missing: string, text: string) =>
    submit("ASK", { missing: [missing], text });
  const hand = (reason: string, pending: string) =>
    submit("HANDOFF", { reason, pending });
  const answer = () => submit("ANSWER");
  if (pausedIntent(claim)) return ask("intent", "请确认是否要停止。");
  if (/跨店|补差|转人工|找客服|人工客服|合并|收款|代我确认/.test(current))
    return hand("MANUAL", "需要客服人工核对您的诉求。");
  const ticket =
    text.match(/T\d{3,}/i)?.[0].toUpperCase() || claim.linkedTicket;
  if (ticket || /进度|退款到账|退款到哪/.test(text)) {
    if (!ticket) return ask("ticketId", "请提供售后单号。");
    if (!facts.get_ticket) return call("get_ticket", { ticketId: ticket });
    return facts.get_ticket.error
      ? ask("ticketId", "没有找到可查询的工单，请核对单号。")
      : answer();
  }
  if (
    /政策|规定|几天|时限|多久|规则|门槛|审核标准|流程/.test(text) &&
    !text.match(/O\d+/i)
  )
    return facts.search_policy
      ? answer()
      : call("search_policy", { query: text.slice(-300) });
  const returnIt =
    /(退货|退掉|退一|退两|退款|退回|退1|退2|要退|改退)/.test(current) ||
    (!/换/.test(current) && /退/.test(text));
  const action = returnIt ? "RETURN" : "EXCHANGE";
  const ids = latestOrder(claim);
  const order = ids.length === 1 ? ids[0] : undefined;
  const query = order ? "get_order_detail" : "search_orders";
  if (!facts[query]) return call(query, order ? { orderId: order } : {});
  if (facts[query].error)
    return ask("orderId", "未找到可查询的订单，请核对本人订单号。");
  const rows = allowedLines(claim, facts);
  if (!/换|退/.test(text)) return answer();
  if (rows.length !== 1 || ids.length > 1)
    return ask(
      "orderId",
      "请先选择一笔订单，逐项办理。" +
        rows.map((x: any) => x.orderId + " " + x.product).join("、"),
    );
  const line = rows[0],
    lineId = line.lineId;
  if (!line.signedAt) return hand("UNSIGNED", "订单尚未签收，需要人工核对。");
  if (!facts.search_policy)
    return call("search_policy", {
      query: returnIt ? "退货退款" : "同款换货",
      action,
    });
  const quantity = statedQuantity(claim, line.bought);
  if (!quantity) return ask("quantity", "您希望办理几件？");
  const params: any = { action, lineId, quantity };
  if (!returnIt) {
    const size = requestedSize(claim);
    if (!size) return ask("size", "您想换成什么尺码？");
    if (!facts.check_inventory)
      return call("check_inventory", { lineId, size });
    const variants = facts.check_inventory.items || [];
    const target = optionsForColor(claim, line, variants).find(
      (x: any) => x.available >= quantity,
    );
    if (!target) return ask("targetSku", "请确认替换颜色或尺码。");
    params.targetSku = target.sku;
  }
  if (!facts.preview_action) return call("preview_action", params);
  if (facts.preview_action.error)
    return hand(
      facts.preview_action.error,
      facts.preview_action.error === "OUT_OF_WINDOW"
        ? "已超出自动受理时间，需要人工核对。"
        : "数量或款式不满足自动受理规则。",
    );
  return submit("PROPOSE");
}
export function fixture(claim: Claim, facts: Facts) {
  const s = createAssistantMessageEventStream(),
    tool = next(claim, facts);
  const msg: AssistantMessage = {
    role: "assistant",
    api: "openai-completions",
    provider: "fixture",
    model: "fixture-v1",
    stopReason: "toolUse",
    content: [{ type: "toolCall", id: randomUUID(), ...tool }],
    timestamp: Date.now(),
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
  };
  s.push({ type: "start", partial: msg });
  s.push({ type: "done", message: msg, reason: "toolUse" });
  s.end(msg);
  return s;
}
