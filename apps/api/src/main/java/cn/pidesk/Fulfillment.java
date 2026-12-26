package cn.pidesk;

import static cn.pidesk.Data.*;

import java.net.URI;
import java.net.http.*;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.sql.Timestamp;
import java.time.*;
import java.util.*;
import javax.crypto.*;
import javax.crypto.spec.SecretKeySpec;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.web.bind.annotation.*;

@RestController
class Fulfillment {

  final Data db;
  final HttpClient client = HttpClient.newBuilder()
    .connectTimeout(Duration.ofSeconds(2))
    .build();

  Fulfillment(Data db) {
    this.db = db;
  }

  static String label(String state) {
    return switch (state) {
      case "WAIT_RETURN" -> "待寄回";
      case "IN_TRANSIT" -> "寄回运输中";
      case "INSPECTING" -> "仓库验收中";
      case "REFUNDING" -> "退款核对中";
      case "SENDING" -> "等待补发";
      case "SHIPPED" -> "已发货";
      case "CLOSED" -> "已完成";
      case "CANCELLED" -> "已撤销";
      default -> "需要人工核对";
    };
  }

  Map<String, Object> ticket(String id) {
    var t = db.one(
      "select t.*,l.order_id,p.snapshot from ticket t join order_line l on l.id=t.line_id join proposal p on p.id=t.proposal_id where t.id=?",
      id
    );
    t.put(
      "shipments",
      db.list(
        "select * from shipment where ticket_id=? order by created_at",
        id
      )
    );
    t.put(
      "history",
      db.list(
        "select data->>'state' state,created_at from run_event where run_id=? and type='ticket.updated' order by seq",
        t.get("runId")
      )
    );
    return t;
  }

  void change(Map<String, Object> t, String state) {
    db.exec(
      "update ticket set state=?,version=version+1 where id=?",
      state,
      t.get("id")
    );
    db.event(
      t.get("runId"),
      "ticket.updated",
      m("ticketId", t.get("id"), "state", state)
    );
    db.audit(
      t.get("runId"),
      "system",
      "ticket.state",
      t.get("id"),
      m("from", t.get("state"), "to", state)
    );
    t.put("state", state);
  }

  void enqueue(Map<String, Object> t, String kind, String tracking) {
    String key = t.get("id") + "-" + kind + "-1";
    var payload = m(
      "opKey",
      key,
      "ticketId",
      t.get("id"),
      "kind",
      kind,
      "currency",
      "CNY",
      "amountFen",
      t.get("amountFen"),
      "qty",
      t.get("qty"),
      "lineId",
      t.get("lineId"),
      "targetSku",
      t.get("targetSku"),
      "trackingNo",
      tracking
    );
    db.exec(
      "insert into operation(op_key,ticket_id,kind,state,payload) values(?,?,?,'PENDING',?::jsonb)",
      key,
      t.get("id"),
      kind,
      json(payload)
    );
    db.exec(
      "insert into outbox(op_key,next_at) values(?,now()+? * interval '1 millisecond')",
      key,
      testing() ? 10 : 2800
    );
  }

  void cancel(Map<String, Object> t) {
    conflict("WAIT_RETURN".equals(t.get("state")));
    db.exec(
      "update order_line set active=active-?,version=version+1 where id=?",
      t.get("qty"),
      t.get("lineId")
    );
    if (t.get("targetSku") != null) db.exec(
      "update stock set held=held-?,version=version+1 where sku=?",
      t.get("qty"),
      t.get("targetSku")
    );
    change(t, "CANCELLED");
  }

  Map<String, Object> user(
    Actor a,
    String id,
    String op,
    Map<String, Object> b
  ) {
    a.need("USER");
    var t = db.one("select * from ticket where id=? for update", id);
    a.owner(t);
    version(t, b);
    conflict(t.get("state").equals("WAIT_RETURN"));
    if (
      op.equals("cancel") || !db.now().isBefore(Instant.parse(s(t, "dueAt")))
    ) cancel(t);
    else {
      check(op.equals("shipments"));
      var number = str(b, "trackingNo");
      check(number.matches("[a-zA-Z0-9-]{6,32}"));
      db.exec(
        "insert into shipment(ticket_id,direction,carrier,tracking_no,state,last_event_at) values(?,'RETURN',?,?,'IN_TRANSIT',?)",
        id,
        clean(str(b, "carrier")),
        number,
        db.time()
      );
      change(t, "IN_TRANSIT");
      enqueue(t, "RECEIVE", number);
    }
    db.audit(
      t.get("runId"),
      a.id(),
      "ticket." + op,
      id,
      m("reason", clean(s(b, "reason")))
    );
    return ticket(id);
  }

  void attention(Map<String, Object> t, String reason) {
    db.exec(
      "update ticket set problem=?,resume_state=state,assignee=null where id=?",
      reason,
      t.get("id")
    );
    change(t, "ATTENTION");
    db.exec(
      "delete from outbox where op_key in (select op_key from operation where ticket_id=?)",
      t.get("id")
    );
  }

  void resume(Map<String, Object> t, String proof) {
    conflict(t.get("state").equals("ATTENTION"));
    Object key = db
      .one(
        "select op_key from operation where ticket_id=? and state='PENDING'",
        t.get("id")
      )
      .get("opKey");
    db.exec(
      "update ticket set problem=null,assignee=null where id=?",
      t.get("id")
    );
    change(t, str(t, "resumeState"));
    db.exec(
      "insert into outbox(op_key,lookup) values(?,true) on conflict do nothing",
      key
    );
    db.audit(
      t.get("runId"),
      t.get("assignee"),
      "resume",
      t.get("id"),
      m("proof", clean(proof))
    );
  }

  @PostMapping("/internal/callbacks/simulator")
  Map<String, Object> callback(
    @RequestHeader("X-Time") long timestamp,
    @RequestHeader("X-Signature") String signature,
    @RequestBody String body
  ) throws Exception {
    permit(Math.abs(System.currentTimeMillis() - timestamp) < 300000);
    var mac = Mac.getInstance("HmacSHA256");
    mac.init(
      new SecretKeySpec(
        env("CALLBACK_SECRET").getBytes(StandardCharsets.UTF_8),
        "HmacSHA256"
      )
    );
    permit(
      MessageDigest.isEqual(
        mac.doFinal((timestamp + "." + body).getBytes(StandardCharsets.UTF_8)),
        HexFormat.of().parseHex(signature)
      )
    );
    db.tx.executeWithoutResult(st -> receive(map(parse(body))));
    return m("ok", true);
  }

  void receive(Map<String, Object> v) {
    String id = str(v, "ticketId"),
      key = str(v, "opKey");
    check(key.equals(id + "-" + str(v, "kind") + "-1"));
    var t = db.one("select * from ticket where id=? for update", id);
    db.exec(
      "insert into inbox(source,event_id,op_key,ticket_id,payload) values('simulator',?,?,?,?::jsonb) on conflict do nothing",
      str(v, "eventId"),
      key,
      id,
      json(v)
    );
    for (var event : db.list(
      "select * from inbox where ticket_id=? and processed=false order by created_at",
      id
    )) {
      var op = db.opt(
        "select * from operation where op_key=? and ticket_id=? for update",
        event.get("opKey"),
        id
      );
      if (op == null) continue;
      if (t.get("state").equals("ATTENTION")) return;
      db.exec(
        "update inbox set processed=true where event_id=?",
        event.get("eventId")
      );
      if (
        "DONE".equals(op.get("state")) ||
        Set.of("CLOSED", "CANCELLED").contains(t.get("state"))
      ) continue;
      var payload = map(event.get("payload"));
      var expected = map(op.get("payload"));
      String kind = str(op, "kind");
      boolean mismatch =
        !Boolean.TRUE.equals(payload.get("success")) ||
        s(payload, "receipt").isBlank() ||
        List.of(
          "ticketId",
          "opKey",
          "kind",
          "amountFen",
          "qty",
          "currency",
          "lineId",
          "targetSku"
        )
          .stream()
          .anyMatch(k -> !Objects.equals(expected.get(k), payload.get(k))) ||
        (!kind.equals("SHIP") &&
          !Objects.equals(
            expected.get("trackingNo"),
            payload.get("trackingNo")
          ));
      if (mismatch) {
        attention(t, "回执与原始操作不符");
        return;
      }
      db.exec(
        "update operation set state='DONE',receipt=?::jsonb where op_key=?",
        json(payload),
        event.get("opKey")
      );
      db.exec("delete from outbox where op_key=?", event.get("opKey"));
      db.audit(
        t.get("runId"),
        "simulator",
        "operation.done",
        event.get("opKey"),
        pick(payload, "receipt", "kind")
      );
      switch (kind) {
        case "RECEIVE" -> {
          db.exec(
            "update shipment set state='RECEIVED',last_event_at=? where ticket_id=? and direction='RETURN'",
            db.time(),
            id
          );
          change(t, "INSPECTING");
          enqueue(t, "INSPECT", null);
        }
        case "INSPECT" -> {
          boolean refund = t.get("action").equals("RETURN");
          change(t, refund ? "REFUNDING" : "SENDING");
          enqueue(t, refund ? "REFUND" : "SHIP", null);
        }
        case "SHIP" -> {
          db.exec(
            "update stock set held=held-?,on_hand=on_hand-?,version=version+1 where sku=?",
            t.get("qty"),
            t.get("qty"),
            t.get("targetSku")
          );
          db.exec(
            "insert into shipment(ticket_id,direction,carrier,tracking_no,state,last_event_at) values(?,'SEND','顺丰速运',?,'SHIPPED',?)",
            id,
            str(payload, "trackingNo"),
            db.time()
          );
          change(t, "SHIPPED");
          enqueue(t, "SIGNED", str(payload, "trackingNo"));
          var early = db.opt(
            "select payload from inbox where ticket_id=? and op_key=? and not processed",
            id,
            id + "-SIGNED-1"
          );
          if (early != null) {
            receive(map(early.get("payload")));
            return;
          }
        }
        case "SIGNED", "REFUND" -> {
          db.exec(
            "update order_line set active=active-?,done=done+?,version=version+1 where id=?",
            t.get("qty"),
            t.get("qty"),
            t.get("lineId")
          );
          db.exec(
            "update ticket set receipt=? where id=?",
            payload.get("receipt"),
            id
          );
          db.exec(
            "update shipment set state='DELIVERED',last_event_at=? where ticket_id=? and direction='SEND'",
            db.time(),
            id
          );
          change(t, "CLOSED");
          db.message(
            t.get("runId"),
            "AGENT",
            kind.equals("REFUND")
              ? "已原路退款 ¥" +
                money(n(t, "amountFen")) +
                "，凭证 " +
                payload.get("receipt") +
                "。"
              : "补发商品已签收，换货完成。"
          );
        }
      }
    }
  }

  HttpResponse<String> request(String path, Object post, boolean test)
    throws Exception {
    var b = HttpRequest.newBuilder(URI.create(env("SIM_URL") + path))
      .timeout(Duration.ofSeconds(6))
      .header(
        "Authorization",
        "Bearer " + env(test ? "EVAL_SECRET" : "CALLBACK_SECRET")
      )
      .header("Content-Type", "application/json");
    if (EvalLanes.count > 1) b
      .header("X-Eval-Lane", "" + EvalLanes.current())
      .header("X-Eval-Link", env("EVAL_LINK"));
    if (post != null) b.POST(HttpRequest.BodyPublishers.ofString(json(post)));
    return client.send(b.build(), HttpResponse.BodyHandlers.ofString());
  }

  @Scheduled(fixedDelayString = "${DISPATCH_MS:200}", initialDelay = 2000)
  void dispatchAll() {
    EvalLanes.each(this::dispatch);
  }

  void dispatch() {
    for (int i = 0; i < 10; i++) {
      var op = db.tx.execute(st ->
        db.opt(
          """
           update outbox set next_at=now()+interval '25 seconds',attempt=attempt+1 where op_key=(
            select op_key from outbox where next_at<=now() order by next_at limit 1 for update skip locked
           ) returning *, (select payload from operation where op_key=outbox.op_key) payload
          """
        )
      );
      if (op == null) return;
      var key = str(op, "opKey");
      boolean lookup = (boolean) op.get("lookup") || n(op, "attempt") > 1;
      try {
        var res = lookup
          ? request("/operations/" + key, null, false)
          : request("/operations", op.get("payload"), false);
        if (lookup && res.statusCode() == 404) res = request(
          "/operations",
          op.get("payload"),
          false
        );
        if (res.statusCode() == 200) {
          var payload = map(parse(res.body()));
          check(key.equals(payload.get("opKey")));
          db.tx.executeWithoutResult(st -> {
            if (lookup) db.audit(
              db
                .one(
                  "select run_id from ticket where id=?",
                  payload.get("ticketId")
                )
                .get("runId"),
              "scheduler",
              "operation.lookup",
              key,
              pick(op, "attempt")
            );
            receive(payload);
          });
          continue;
        }
      } catch (Exception ignored) {
        /* A missing response is not evidence of failure. Reconcile by the same key. */
      }
      db.tx.executeWithoutResult(st -> {
        var t = db.opt(
          "select * from ticket where id=? for update",
          map(op.get("payload")).get("ticketId")
        );
        if (
          t == null ||
          db.opt("select * from outbox where op_key=?", key) == null
        ) return;
        int attempt = n(op, "attempt");
        db.audit(
          t.get("runId"),
          "scheduler",
          "operation.unknown",
          key,
          m("attempt", attempt)
        );
        if (attempt > 5) attention(t, "回查未取得凭证，请核对模拟账本。");
        else db.exec(
          "update outbox set lookup=true,next_at=now()+? * interval '1 second' where op_key=?",
          testing() ? 0 : new int[] { 5, 30, 120, 600, 1800 }[attempt - 1],
          key
        );
      });
    }
  }

  @Scheduled(fixedDelay = 10000, initialDelay = 3000)
  void expireAll() {
    EvalLanes.each(this::expire);
  }

  void expire() {
    db.tx.executeWithoutResult(st -> {
      for (var t : db.list(
        "select * from ticket where state='WAIT_RETURN' and due_at<=? for update skip locked",
        db.time()
      ))
        cancel(t);
    });
  }

  @Scheduled(fixedDelay = 3600000, initialDelay = 60000)
  void reconcileAll() {
    EvalLanes.each(this::reconcile);
  }

  void reconcile() {
    db.tx.executeWithoutResult(st -> {
      for (var row : db.list(
        "select sku,held from stock where held<>(select coalesce(sum(qty),0) from ticket where target_sku=sku and coalesce(resume_state,state) in ('WAIT_RETURN','IN_TRANSIT','INSPECTING','SENDING') and state not in ('CLOSED','CANCELLED','SHIPPED'))"
      ))
        db.audit(null, "scheduler", "inventory.mismatch", row.get("sku"), row);
      db.exec(
        "insert into outbox(op_key,lookup) select op_key,true from operation o join ticket t on o.ticket_id=t.id where o.state='PENDING' and t.state not in ('ATTENTION','CLOSED','CANCELLED') on conflict do nothing"
      );
      db.exec(
        "delete from audit_log where created_at<now()-case when actor='worker' then interval '30 days' else interval '180 days' end"
      );
    });
  }
}
