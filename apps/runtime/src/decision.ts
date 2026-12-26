import Ajv from "ajv";
import schema from "../../../contracts/schemas/decision.json";
import type { Facts } from "./runtime";

const validate = new Ajv({ strict: false }).compile(schema);
// Model-facing arguments contain no server identifiers. Bind the selected decision
// to the evidence of this lease, never to user-supplied or previous-turn references.
export const decisionInput = {
  type: "object",
  properties: {
    kind: { type: "string", enum: ["PROPOSE", "ANSWER", "ASK", "HANDOFF"] },
    text: { type: "string", minLength: 1, maxLength: 500 },
    missing: {
      type: "array",
      items: { type: "string", minLength: 1, maxLength: 70 },
      minItems: 1,
      maxItems: 12,
    },
    reason: { type: "string", minLength: 1, maxLength: 70 },
    pending: { type: "string", minLength: 1, maxLength: 500 },
  },
  required: ["kind"],
  additionalProperties: false,
};
export function bindDecision(input: Record<string, any>, facts: Facts) {
  const decision = { ...input } as Record<string, any>;
  const p = facts.preview_action;
  const order = facts.get_order_detail || facts.search_orders;
  const policy = facts.search_policy;
  if (decision.kind === "PROPOSE") {
    if (
      !p?.previewRef ||
      !order?.items?.some((x: any) => x.lineId === p.lineId) ||
      !policy?.items?.some(
        (x: any) => x.clauseId === p.clauseId && x.version === p.policyVersion,
      )
    )
      throw Error("请先核对订单、匹配的政策和成功的试算");
    Object.assign(decision, {
      action: p.action,
      lineId: p.lineId,
      quantity: p.quantity,
      previewRef: p.previewRef,
      evidence: [order.ref, policy.ref, p.ref],
    });
    if (p.targetSku) decision.targetSku = p.targetSku;
  } else {
    decision.evidence = Object.values(facts)
      .filter((x) => x.ref && !x.previewRef)
      .map((x) => x.ref);
    if (decision.kind === "ANSWER") decision.text ||= "以下是已核实的信息。";
  }
  if (!validate(decision))
    throw Error("请按决策类型填写必填字段，删除其他字段");
  return decision;
}
