package cn.pidesk;

import static cn.pidesk.Data.*;

import com.fasterxml.jackson.databind.ObjectMapper;
import io.modelcontextprotocol.common.McpTransportContext;
import io.modelcontextprotocol.json.jackson2.JacksonMcpJsonMapper;
import io.modelcontextprotocol.server.McpStatelessServerFeatures.SyncToolSpecification;
import io.modelcontextprotocol.server.transport.WebMvcStatelessServerTransport;
import io.modelcontextprotocol.spec.McpSchema;
import java.time.*;
import java.util.*;
import org.springframework.context.annotation.*;
import org.springframework.core.io.ClassPathResource;
import org.springframework.stereotype.*;

@Configuration
class Tools {

  final Data db;
  final Orders orders;
  final Knowledge kb;
  final Map<String, Object> tools = load("tools"),
    decisions = load("decision");

  Tools(Data db, Orders orders, Knowledge kb) {
    this.db = db;
    this.orders = orders;
    this.kb = kb;
  }

  static Map<String, Object> load(String name) {
    try (
      var in = new ClassPathResource(
        "contracts/schemas/" + name + ".json"
      ).getInputStream()
    ) {
      return map(mapper.readValue(in, Object.class));
    } catch (Exception e) {
      throw new IllegalStateException(e);
    }
  }

  static void validate(Map<String, Object> schema, Object v) {
    if (schema.containsKey("oneOf")) {
      int matches = 0;
      for (Object option : (List<?>) schema.get("oneOf")) {
        try {
          validate(map(option), v);
          matches++;
        } catch (Failure f) {}
      }
      check(matches == 1);
      return;
    }
    if (schema.containsKey("const")) check(schema.get("const").equals(v));
    if (schema.containsKey("enum")) check(
      ((List<?>) schema.get("enum")).contains(v)
    );
    switch (s(schema, "type")) {
      case "object" -> {
        var b = map(v);
        var properties = map(schema.get("properties"));
        check(
          properties.keySet().containsAll(b.keySet()) &&
            b.keySet().containsAll((List<?>) schema.get("required"))
        );
        b.forEach((k, val) -> validate(map(properties.get(k)), val));
      }
      case "integer" -> check(
        v instanceof Integer num &&
          num >= n(schema, "minimum") &&
          num <= n(schema, "maximum")
      );
      case "string" -> check(
        v instanceof String t &&
          !t.isBlank() &&
          t.length() <= n(schema, "maxLength")
      );
      case "array" -> {
        check(
          v instanceof List<?> list &&
            list.size() <= 12 &&
            (!schema.containsKey("minItems") || !list.isEmpty())
        );
        for (Object item : (List<?>) v)
          validate(map(schema.get("items")), item);
      }
    }
  }

  @Bean
  WebMvcStatelessServerTransport transport(ObjectMapper objectMapper) {
    return WebMvcStatelessServerTransport.builder()
      .jsonMapper(new JacksonMcpJsonMapper(objectMapper))
      .messageEndpoint("/mcp")
      .contextExtractor(request ->
        McpTransportContext.create(
          m(
            "lease",
            request.headers().firstHeader("X-Lease"),
            "lane",
            EvalLanes.current()
          )
        )
      )
      .build();
  }

  @Bean
  List<SyncToolSpecification> toolSpecs() {
    return tools
      .entrySet()
      .stream()
      .map(e -> {
        var spec = new McpSchema.Tool(
          e.getKey(),
          null,
          e.getKey(),
          mapper.convertValue(e.getValue(), McpSchema.JsonSchema.class),
          null,
          null,
          null
        );
        return new SyncToolSpecification(spec, (ctx, req) -> {
          var result = EvalLanes.in((Integer) ctx.get("lane"), () ->
            db.tx.execute(tx ->
              invoke((String) ctx.get("lease"), req.name(), req.arguments())
            )
          );
          return new McpSchema.CallToolResult(json(result), false);
        });
      })
      .toList();
  }

  Map<String, Object> leased(String token) {
    var r = db.opt(
      "select * from agent_run where lease_token=? and lease_until>now() and state='RUNNING' for update",
      token
    );
    require(r != null, 409, "STALE_LEASE", "任务已更新");
    return r;
  }

  Map<String, Object> invoke(
    String token,
    String name,
    Map<String, Object> args
  ) {
    var r = leased(token);
    var owner = r.get("ownerId");
    var run = r.get("id");
    long begin = System.nanoTime();
    Map<String, Object> v;
    try {
      validate(map(tools.get(name)), args);
      v = switch (name) {
        case "search_orders" -> {
          int offset = s(args, "cursor").isEmpty()
            ? 0
            : Integer.parseInt(s(args, "cursor"));
          check(offset >= 0);
          var ls = orders
            .lines(owner, "", s(args, "keyword"))
            .stream()
            .filter(
              l ->
                s(l, "orderedAt").compareTo(s(args, "from")) >= 0 &&
                (s(args, "to").isEmpty() ||
                  s(l, "orderedAt").substring(0, 10).compareTo(s(args, "to")) <=
                  0)
            )
            .skip(offset)
            .limit(11)
            .toList();
          yield m(
            "items",
            ls.stream().limit(10).toList(),
            "nextCursor",
            ls.size() > 10 ? "" + (offset + 10) : null
          );
        }
        case "get_order_detail" -> {
          var ls = orders.lines(owner, str(args, "orderId"), "");
          if (ls.isEmpty()) throw missing();
          yield m("items", ls);
        }
        case "search_policy" -> m(
          "items",
          kb.search(
            str(args, "query"),
            s(args, "action"),
            s(args, "category"),
            run
          )
        );
        case "check_inventory" -> m(
          "items",
          orders.variants(
            owner,
            str(args, "lineId"),
            str(args, "size").toUpperCase()
          )
        );
        case "preview_action" -> orders.preview(r, args);
        case "get_ticket" -> db.one(
          "select id,state,action,amount_fen,qty,receipt,due_at from ticket where owner_id=? and id=?",
          owner,
          str(args, "ticketId")
        );
        default -> throw bad();
      };
    } catch (Failure f) {
      v = m("error", f.code);
    }
    if (v.get("items") instanceof List<?> ls && ls.isEmpty()) v.put(
      "error",
      "NOT_FOUND"
    );
    if (!v.containsKey("error")) {
      String ref = name + ":" + fingerprint(v).substring(0, 14);
      db.exec(
        "insert into evidence(run_id,intent_rev,ref,source,facts) values(?,?,?,?,?::jsonb) on conflict do nothing",
        run,
        r.get("intentRev"),
        ref,
        name,
        json(v)
      );
      v.put("ref", ref);
    }
    db.audit(
      run,
      "worker",
      name,
      run,
      m(
        "fields",
        pick(args, "action", "quantity", "size"),
        "ref",
        v.get("ref"),
        "error",
        v.get("error"),
        "durationMs",
        (System.nanoTime() - begin) / 1000000
      )
    );
    db.event(
      run,
      "tool.finished",
      m("name", name, "ok", !v.containsKey("error"))
    );
    return v;
  }

  String answer(List<Map<String, Object>> evidence) {
    var lines = new LinkedHashSet<String>();
    for (var e : evidence) {
      var facts = map(e.get("facts"));
      if (e.get("source").equals("get_ticket")) {
        lines.add(
          "售后单 " +
            facts.get("id") +
            " · " +
            Fulfillment.label(s(facts, "state")) +
            (facts.get("receipt") == null
              ? ""
              : "，凭证 " + facts.get("receipt"))
        );
        continue;
      }
      if (!(facts.get("items") instanceof List<?> items)) continue;
      for (Object o : items) {
        var x = map(o);
        switch (s(e, "source")) {
          case "search_orders", "get_order_detail" -> lines.add(
            x.get("orderId") +
              " · " +
              x.get("product") +
              " " +
              x.get("color") +
              " " +
              x.get("size") +
              " 码，共 " +
              x.get("bought") +
              " 件，实付单价 ¥" +
              money(n(x, "paidFen")) +
              "，剩余 " +
              x.get("available") +
              " 件" +
              (x.get("signedAt") == null
                ? "，尚未签收"
                : "，签收于 " +
                  Instant.parse(s(x, "signedAt"))
                    .atZone(ZoneId.of("Asia/Shanghai"))
                    .toLocalDate())
          );
          case "search_policy" -> {
            if (
              n(x, "version") != n(kb.active(), "revision")
            ) throw new Failure(409, "RULE_CHANGED", "政策已变化");
            lines.add(
              x.get("clauseId") +
                " · " +
                x.get("effective") +
                " 生效\n" +
                x.get("body")
            );
          }
          case "check_inventory" -> lines.add(
            x.get("color") +
              " " +
              x.get("size") +
              " 码，库存 " +
              x.get("available") +
              " 件"
          );
        }
      }
    }
    return String.join("\n\n", lines);
  }

  void finish(Map<String, Object> r, Map<String, Object> d) {
    validate(decisions, d);
    var run = r.get("id");
    List<Map<String, Object>> evidence = new ArrayList<>();
    for (Object ref : (List<?>) d.getOrDefault("evidence", List.of())) {
      var ev = db.opt(
        "select source,facts from evidence where run_id=? and intent_rev=? and ref=?",
        run,
        r.get("intentRev"),
        ref
      );
      require(ev != null, 422, "BAD_REFERENCE", "证据无效");
      evidence.add(ev);
    }
    switch (str(d, "kind")) {
      case "ASK" -> {
        String msg = clean(str(d, "text"));
        if (msg.matches("(?s).*(已退款|已创建|已受理|已预留|退款成功).*")) msg =
          "请补充订单、商品和需要办理的数量。";
        db.message(run, "AGENT", msg);
        db.move(run, "WAIT_INPUT");
      }
      case "HANDOFF" -> orders.handoff(r, str(d, "reason"), str(d, "pending"));
      case "ANSWER" -> {
        String text = answer(evidence);
        if (text.isBlank()) orders.handoff(
          r,
          "NO_EVIDENCE",
          "需要核对信息来源。"
        );
        else {
          db.message(run, "AGENT", text);
          db.move(run, "COMPLETED");
        }
      }
      case "PROPOSE" -> {
        var snap = db.one(
          "select snapshot from preview where run_id=? and intent_rev=? and id=?",
          run,
          r.get("intentRev"),
          d.get("previewRef")
        );
        var plan = map(snap.get("snapshot"));
        boolean line = false,
          policy = false;
        for (var ev : evidence) {
          var facts = map(ev.get("facts"));
          if (
            facts.get("items") instanceof List<?> items
          ) for (Object item : items) {
            var x = map(item);
            line |= plan.get("lineId").equals(x.get("lineId"));
            policy |=
              plan.get("clauseId").equals(x.get("clauseId")) &&
              plan.get("policyVersion").equals(x.get("version"));
          }
        }
        require(
          line && policy,
          422,
          "BAD_REFERENCE",
          "缺少匹配的订单或政策证据"
        );
        orders.propose(r, d);
      }
    }
  }
}
