import { test, expect } from "vitest";
import Ajv from "ajv";
import flow from "./examples/exchange.json";
import proposal from "./schemas/proposal.json";
import invalidated from "./schemas/invalidated.json";
import receipt from "./schemas/receipt.json";
import decision from "./schemas/decision.json";
const check = new Ajv();
test("C02 旧卡失效后只允许新卡", () => {
  for (const card of [flow.proposal, flow.revised])
    expect(check.validate(proposal, card)).toBe(true);
  expect(check.validate(invalidated, flow.invalidated)).toBe(true);
  expect(flow.invalidated.proposalId).toBe(flow.proposal.id);
  expect(flow.revised.revision).toBeGreaterThan(flow.proposal.revision);
});
test("C03 仅受理回执可声明成功", () => {
  expect(check.validate(receipt, flow.receipt)).toBe(true);
  expect(check.validate(receipt, { ...flow.receipt, ticketId: null })).toBe(
    false,
  );
  expect(
    check.validate(decision, {
      kind: "ANSWER",
      text: "已退款",
      evidence: [],
      amountFen: 1,
    }),
  ).toBe(false);
});
