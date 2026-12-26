import { describe, test, expect } from "vitest";
import { singleDecision, keepContext, verifyTools } from "./runtime";
import schema from "../../../contracts/schemas/tools.json";

describe("Pi 工具边界", () => {
  test("混合批次与多个决策不能提交", () => {
    expect(singleDecision([{ type: "toolCall" }, { type: "toolCall" }])).toBe(
      false,
    );
    expect(singleDecision([{ type: "text" }, { type: "toolCall" }])).toBe(true);
  });
  test("MCP 名单与参数必须完全匹配", () => {
    const list = Object.entries(schema).map(([name, inputSchema]) => ({
      name,
      inputSchema,
    }));
    verifyTools(list.toReversed());
    expect(() =>
      verifyTools([...list, { name: "refund", inputSchema: {} }]),
    ).toThrow();
    expect(() => verifyTools(list.slice(1))).toThrow();
    expect(() =>
      verifyTools([...list.slice(1), { ...list[0], inputSchema: {} }]),
    ).toThrow();
  });
  test("裁剪只删除完整的旧轮次", () => {
    const messages: any = [
      { role: "system" },
      { role: "user" },
      { role: "assistant", content: "x".repeat(25000) },
      { role: "toolResult" },
      { role: "assistant" },
      { role: "toolResult" },
    ];
    expect(keepContext(messages)).toEqual([
      messages[0],
      messages[1],
      ...messages.slice(4),
    ]);
  });
});
