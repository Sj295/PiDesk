import { normalizeContext } from "@earendil-works/pi-ai";
import { live, primary } from "../apps/runtime/src/model";
import schemas from "./schemas/tools.json";
import assert from "node:assert/strict";
const ctx = normalizeContext({
  systemPrompt: "仅调用 get_order_detail 读取用户明确指定的订单。",
  tools: [
    {
      name: "get_order_detail",
      description: "查询本人订单明细",
      parameters: schemas.get_order_detail,
    },
  ],
  messages: [
    { role: "user", content: "查询我的订单 O100", timestamp: Date.now() },
  ],
});
const msg = await live(primary, ctx, {
  signal: AbortSignal.timeout(30000),
}).result();
const call = msg.content.find((x) => x.type === "toolCall");
console.log(
  JSON.stringify({
    model: primary,
    stop: msg.stopReason,
    tool: call?.name,
    input: msg.usage.input,
    output: msg.usage.output,
    error: msg.errorMessage?.replace(/sk-[\w-]+/g, "***").slice(0, 180),
  }),
);
assert.equal(call?.name, "get_order_detail");
assert.deepEqual(call?.arguments, { orderId: "O100" });
