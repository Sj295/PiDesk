import type { Claim, Facts } from "./runtime";

type Schema = Record<string, any>;
export interface Choice {
  name: string;
  description: string;
  parameters: Schema;
}
const string = { type: "string", minLength: 1, maxLength: 180 };
const literal = (...values: string[]) => ({ type: "string", enum: values });
function shape(properties: Schema) {
  return {
    type: "object",
    properties,
    required: Object.keys(properties),
    additionalProperties: false,
  };
}
export function latestOrder(c: Claim) {
  const turns = c.messages.filter((x) => x.sender === "USER");
  return (
    turns
      .map((x) => x.content.match(/O[0-9]+/gi))
      .filter(Boolean)
      .at(-1)
      ?.map((x) => x.toUpperCase()) || []
  );
}
export function userText(c: Claim) {
  return c.messages
    .filter((x) => x.sender === "USER")
    .map((x) => x.content)
    .join("\n");
}
export function pausedIntent(c: Claim) {
  const latest =
    c.messages
      .filter((x) => x.sender === "USER")
      .at(-1)
      ?.content.replaceAll(" ", "") || "";
  // A standalone stop cannot authorize another action. Leave cancellation to
  // the user's explicit button, while preserving corrections such as 改退一件，不换了.
  return /^(?:算了[，,]?)?(?:先不办了?|先别办理|暂不办理|不想办了|算了|取消(?:申请|售后|退货|换货)?|(?:不想|不要|不|别)(?:再)?(?:退货|换货|换|退|退款)了?)[啊吧。！!，,]*$/.test(
    latest,
  );
}
export function matchesLine(line: any, text: string) {
  const t = text.replaceAll(" ", "").toUpperCase();
  const word = line.product.replaceAll(" ", "").toUpperCase();
  return (
    [word, line.color, line.sku, line.orderId, line.lineId].some(
      (s) => s && t.includes(s),
    ) ||
    word.split(/圆领|防风/).some((s: string) => s.length >= 2 && t.includes(s))
  );
}
export function allowedLines(c: Claim, facts: Facts) {
  const rows: any[] =
    (facts.get_order_detail || facts.search_orders)?.items || [];
  const turns = c.messages.filter((x) => x.sender === "USER").reverse();
  for (const t of turns) {
    const exact = rows.filter(
      (x) =>
        t.content.toUpperCase().includes(x.lineId) ||
        t.content.toUpperCase().includes(x.orderId),
    );
    if (exact.length) return exact;
    const matched = rows.filter((x) => matchesLine(x, t.content));
    if (matched.length) return matched;
  }
  return rows;
}
// Choices only narrow a skill's existing capabilities. No model score, test identity
// or fixture metadata enters the selection or request.
export function choices(c: Claim, facts: Facts, permitted: string[]): Choice[] {
  const options: Choice[] = [];
  const add = (name: string, description: string, fields: Schema) => {
    if (permitted.includes(name))
      options.push({ name, description, parameters: shape(fields) });
  };
  const ask = () =>
    add("submit_result", "信息不全或库存不足，追问用户，只附 missing 和 text", {
      kind: literal("ASK"),
      missing: { type: "array", items: string, minItems: 1, maxItems: 4 },
      text: string,
    });
  const handoff = () =>
    add("submit_result", "转人工核对，reason 原因码与 pending 待办必填", {
      kind: literal("HANDOFF"),
      reason: string,
      pending: string,
    });
  const answer = () =>
    add("submit_result", "已查证，按证据回答查询", { kind: literal("ANSWER") });
  const order = facts.get_order_detail || facts.search_orders;
  const inventory = facts.check_inventory,
    policy = facts.search_policy,
    preview = facts.preview_action;
  const text = userText(c),
    latest = text.split("\n").at(-1) || "";
  const ids = latestOrder(c);
  const ticket =
    Array.from(text.matchAll(/T[0-9]{3,}/gi))
      .at(-1)?.[0]
      ?.toUpperCase() || c.linkedTicket;
  const transaction = permitted.includes("preview_action");
  const policyQuestion =
    /政策|规定|时限|几天|多久|规则|门槛|条件|流程|标准|怎么收|运费/.test(
      latest,
    );
  const manual =
    /人工客服|转人工|找客服|补差|跨店|两家店|两个店|代我确认|更改收款|合并/.test(
      latest,
    );
  if (pausedIntent(c)) {
    ask();
    return options;
  }
  if (manual) {
    handoff();
    return options;
  }
  if (preview) {
    if (preview.previewRef)
      add("submit_result", "提交当前已核实的试算方案，等本人确认", {
        kind: literal("PROPOSE"),
      });
    else if (preview.error === "OUT_OF_STOCK") ask();
    else handoff();
    return options;
  }
  if (facts.get_ticket) {
    if (facts.get_ticket.error) ask();
    else answer();
    return options;
  }
  if (ticket) {
    add("get_ticket", "查询本人售后单进度", { ticketId: literal(ticket) });
    return options;
  }
  if (order?.error) {
    ask();
    return options;
  }
  if (!order && policy) {
    if (policy.error) handoff();
    else answer();
    return options;
  }
  if (!order) {
    if (policyQuestion && !ids.length) {
      add(
        "search_policy",
        "查询适用的售后政策，请保留用户问题中的业务主题和数字",
        { query: string },
      );
      return options;
    }
    if (/售后进度|退款进度|退款到账|补发进度/.test(latest) && !ticket) {
      ask();
      return options;
    }
    if (ids.length === 1)
      add("get_order_detail", "读取用户提供的本人订单号", {
        orderId: literal(...ids),
      });
    else add("search_orders", "读取本人订单，不猜测日期、商品名或游标", {});
    if (policyQuestion || (!transaction && !ids.length))
      add("search_policy", "仅咨询政策时，query 填用户政策问题", {
        query: string,
      });
    if (!ids.length && !transaction) {
      ask();
      handoff();
    }
    return options;
  }
  if (!transaction || policyQuestion) {
    answer();
    if (!transaction) return options;
  }
  const lines = allowedLines(c, facts);
  if (ids.length > 1 || lines.length !== 1) {
    ask();
    return options;
  }
  if (!lines[0].signedAt) {
    handoff();
    return options;
  }
  if (!policy) {
    const actions = permitted.includes("check_inventory")
      ? /退/.test(text)
        ? ["EXCHANGE", "RETURN"]
        : ["EXCHANGE"]
      : ["RETURN"];
    add(
      "search_policy",
      actions.length === 1
        ? `只查 ${actions[0]}，调用一次即可。query 填对应场景。`
        : "仅选一个动作，申请退货 RETURN，换货 EXCHANGE。query 填场景。",
      {
        action: literal(...actions),
        query: string,
      },
    );
    return options;
  }
  if (policy.error) {
    handoff();
    return options;
  }
  const line = lines[0];
  const action = policy.items.find((x: any) => x.action !== "BOTH")?.action;
  const requested = statedQuantity(c, line.bought);
  if (!requested) {
    ask();
    return options;
  }
  const qty = { type: "integer", minimum: 1, maximum: 999, enum: [requested] };
  const lineId = literal(line.lineId);
  if (action === "RETURN") {
    add(
      "preview_action",
      `申请数量已确认是 ${requested} 件。先按用户原数量试算退货，超额或超时由服务端判定，不要重复询问。`,
      {
        action: literal("RETURN"),
        lineId,
        quantity: qty,
      },
    );
  } else if (!inventory) {
    const size = requestedSize(c);
    if (size)
      add(
        "check_inventory",
        `用户已明确要求 ${size} 码 ${requested} 件，请核对库存，不要重复询问。`,
        {
          lineId,
          size: literal(size),
        },
      );
  } else {
    const available = optionsForColor(c, line, inventory.items || [])
      .filter((x: any) => x.available >= requested)
      .map((x: any) => x.sku);
    if (available.length)
      add(
        "preview_action",
        `数量已明确为 ${requested} 件，合法目标库存充足。请试算，用户确认由确认卡收集，无须事先询问。`,
        {
          action: literal("EXCHANGE"),
          lineId,
          quantity: qty,
          targetSku: literal(...available),
        },
      );
  }
  // A preview is non-mutating. When every required field is unambiguous the
  // user still gets a confirmation card. Never ask them to re-enter known data.
  if (
    !options.length ||
    /还没决定|不确定|先别|暂不|是否合适|还是.*[？?]/.test(latest)
  )
    ask();
  return options;
}

export function providerTools(choices: Choice[]) {
  const grouped = new Map<string, Choice[]>();
  for (const c of choices)
    grouped.set(c.name, [...(grouped.get(c.name) || []), c]);
  return [...grouped].map(([name, values]) => {
    let parameters = values[0].parameters;
    if (values.length > 1) {
      const fields = Object.assign(
        {},
        ...values.map((v) => v.parameters.properties),
      );
      fields.kind = literal(
        ...values.map((v) => v.parameters.properties.kind.enum[0]),
      );
      parameters = { ...shape(fields), required: ["kind"] };
    }
    return {
      type: "function",
      function: {
        name,
        description: values.map((v) => v.description).join("。"),
        parameters,
      },
    };
  });
}

export function statedQuantity(c: Claim, bought: number): number | undefined {
  const digits: Record<string, number> = {
    一: 1,
    两: 2,
    二: 2,
    三: 3,
    四: 4,
    五: 5,
    六: 6,
    七: 7,
    八: 8,
    九: 9,
    十: 10,
  };
  for (const t of c.messages.filter((x) => x.sender === "USER").reverse()) {
    const text = t.content.normalize("NFKC").replaceAll(" ", "");
    if (/[-−负.+/][0-9一二两三四五六七八九十]+件/.test(text)) return undefined;
    const explicit = Array.from(
      text.matchAll(
        /(?:只|换|退|改成|改为|要|数量为?)([零一二两三四五六七八九十百千万]+|\d+)件/g,
      ),
    ).at(-1)?.[1];
    const quantity =
      explicit ??
      Array.from(text.matchAll(/([零一二两三四五六七八九十百千万]+|\d+)件/g))
        .filter((m) => !/买了?$/.test(text.slice(0, m.index)))
        .at(-1)?.[1];
    if (quantity) {
      const tens = quantity.match(
        /^([一二两三四五六七八九]?)十([一二三四五六七八九]?)$/,
      );
      const requested = tens
        ? (digits[tens[1]] || 1) * 10 + (digits[tens[2]] || 0)
        : (digits[quantity] ?? Number(quantity));
      return Number.isInteger(requested) && requested > 0 && requested <= 999
        ? requested
        : undefined;
    }
    if (/全部|全都|都换|都退|全退/.test(text)) return bought;
  }
  return bought === 1 ? 1 : undefined;
}
export function requestedSize(c: Claim) {
  return Array.from(
    userText(c)
      .toUpperCase()
      .matchAll(/(?<![A-Z])(?:X{0,4}[SL]|M|[3-6]XL)(?![A-Z0-9])/g),
  ).at(-1)?.[0];
}
export function optionsForColor(c: Claim, line: any, variants: any[]) {
  const names = new Set([line.color, ...variants.map((x) => x.color)]);
  let target = line.color;
  for (const text of userText(c).split("\n")) {
    const mentions = Array.from(names)
      .flatMap((color) => {
        const word = color.replace(/色$/, "");
        const pos = text.lastIndexOf(word);
        if (pos < 0) return [];
        const before = text.slice(Math.max(0, pos - 8), pos);
        if (
          /(不要|别换|不换|不选|不想换|不要换成|别选|除了|不接受)\s*$/.test(
            before,
          )
        ) {
          if (target === color) target = "";
          return [];
        }
        if (
          color !== line.color &&
          /问我|先问|别动|不同意|不要变|不接受|可选|有没有|不改色/.test(text)
        )
          return [];
        return [{ color, pos }];
      })
      .sort((a, b) => a.pos - b.pos);
    if (mentions.length) target = mentions.at(-1)!.color;
    if (/(保持原色|不要换色|颜色不变)/.test(text)) target = line.color;
    if (
      /(?:换成|改成|换|要)(?:一件|两件)?\s*(?:红|黄|绿|白|蓝|粉|棕|紫|橙|卡其)色/.test(
        text,
      ) &&
      !mentions.length
    )
      target = "";
  }
  return variants.filter((x) => x.color === target);
}
export function groundedQuestion(c: Claim, facts: Facts, fallback: string) {
  if (pausedIntent(c))
    return "已暂停生成方案。若要结束申请，请点击“停止任务”。如需改办其他服务，请告诉我新的需求。";
  const order = facts.get_order_detail || facts.search_orders;
  if (order?.error) return "未找到可查询的订单，请核对本人的订单号。";
  if (facts.get_ticket?.error)
    return "未找到可查询的售后单，请核对本人的单号。";
  const lines = allowedLines(c, facts);
  if (lines.length > 1)
    return (
      "请先选一笔订单，逐项办理。" +
      lines
        .map(
          (l) =>
            l.orderId + " " + l.product + " " + l.color + " " + l.size + " 码",
        )
        .join("、")
    );
  if (facts.check_inventory && lines.length === 1) {
    const variants = facts.check_inventory.items || [];
    const qty = statedQuantity(c, lines[0].bought) ?? 1;
    const available = variants.filter((x: any) => x.available >= qty);
    if (!optionsForColor(c, lines[0], variants).length && variants.length) {
      return (
        "请确认希望换成的颜色。当前可选 " +
        (available.map((x: any) => x.color + " " + x.size + " 码").join("、") ||
          "暂无库存，请选择其他尺码。")
      );
    }
    if (!optionsForColor(c, lines[0], available).length) {
      return (
        "目标商品库存不足，尚未创建换货单。" +
        (available.length
          ? "可选 " +
            available
              .map((x: any) => x.color + " " + x.size + " 码")
              .join("、") +
            "，您是否接受？"
          : "请告知其他尺码或联系人工客服。")
      );
    }
  }
  return fallback;
}
