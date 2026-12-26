package cn.pidesk;

import static cn.pidesk.Data.*;

import java.sql.Timestamp;
import java.time.*;
import java.util.*;
import org.springframework.stereotype.Service;

@Service
class Orders {

  final Data db;
  final Knowledge kb;

  Orders(Data db, Knowledge kb) {
    this.db = db;
    this.kb = kb;
  }

  static final String LINES =
    "select l.id line_id,l.order_id,o.signed_at,o.ordered_at,l.sku,l.bought,l.active,l.done,l.version,l.paid_fen,l.bought-l.active-l.done available,s.product,s.color,s.size from order_line l join orders o on l.order_id=o.id join stock s on s.sku=l.sku where o.owner_id=?";

  List<Map<String, Object>> lines(Object owner, String order, String keyword) {
    return db.list(
      LINES +
        " and (o.id=? or ?='') and (replace(s.product||l.sku||s.color||o.id,' ','') ilike ?) order by o.ordered_at desc,o.id,l.id",
      owner,
      order,
      order,
      "%" + keyword.replace(" ", "") + "%"
    );
  }

  Map<String, Object> line(Object owner, Object id, boolean lock) {
    return db.one(
      LINES + " and l.id=?" + (lock ? " for update of l" : ""),
      owner,
      id
    );
  }

  List<Map<String, Object>> variants(Object owner, Object id, String size) {
    var line = line(owner, id, false);
    return db.list(
      "select sku,color,size,on_hand-held available,version from stock where product=? and price=? and sku<>? and (size=? or ?='') order by sku",
      line.get("product"),
      line.get("paidFen"),
      line.get("sku"),
      size,
      size
    );
  }

  Map<String, Object> calculate(
    Object owner,
    Map<String, Object> b,
    boolean lock
  ) {
    String action = str(b, "action"),
      target = s(b, "targetSku");
    int qty = n(b, "quantity");
    check(
      Set.of("RETURN", "EXCHANGE").contains(action) && qty > 0 && qty < 1000
    );
    var p = kb.active();
    if (lock) {
      var current = db.one(
        "select revision from policy_version where status='PUBLISHED' for share"
      );
      conflict(current.get("revision").equals(p.get("revision")));
    }
    var line = line(owner, str(b, "lineId"), lock);
    if (line.get("signedAt") == null) return m("error", "UNSIGNED");
    var age = Duration.between(Instant.parse(s(line, "signedAt")), db.now());
    if (
      age.isNegative() ||
      age.compareTo(Duration.ofHours(n(p, "windowHours"))) >= 0
    ) return m("error", "OUT_OF_WINDOW");
    if (qty > n(line, "available")) return m("error", "QUANTITY");
    long amount = (long) qty * n(line, "paidFen");
    var r = m(
      "action",
      action,
      "orderId",
      line.get("orderId"),
      "lineId",
      line.get("lineId"),
      "quantity",
      qty,
      "amountFen",
      amount,
      "originalSku",
      line.get("sku"),
      "product",
      line.get("product"),
      "original",
      s(line, "color") + " " + s(line, "size"),
      "targetSku",
      null,
      "policyVersion",
      p.get("revision"),
      "clauseId",
      action.equals("EXCHANGE") ? "EX07" : "RE07",
      "effective",
      Instant.parse(s(p, "startsAt"))
        .atZone(ZoneId.of("Asia/Shanghai"))
        .toLocalDate()
        .toString(),
      "reviewRequired",
      amount >= n(p, "reviewFen"),
      "lineVersion",
      line.get("version")
    );
    if ("EXCHANGE".equals(action)) {
      var sku = db.opt(
        "select sku,color,size,version,on_hand-held available from stock where sku=? and product=? and price=? and sku<>?" +
          (lock ? " for update" : ""),
        target,
        line.get("product"),
        line.get("paidFen"),
        line.get("sku")
      );
      if (sku == null) return m("error", "UNSUPPORTED");
      if (n(sku, "available") < qty) return m("error", "OUT_OF_STOCK");
      r.putAll(
        m(
          "targetSku",
          target,
          "target",
          s(sku, "color") + " " + s(sku, "size"),
          "stockVersion",
          sku.get("version")
        )
      );
    } else check(target.isEmpty());
    return r;
  }

  Map<String, Object> preview(Map<String, Object> run, Map<String, Object> b) {
    var snap = calculate(run.get("ownerId"), b, false);
    if (snap.containsKey("error")) return snap;
    String ref = "pv_" + id();
    db.exec(
      "insert into preview(id,run_id,intent_rev,snapshot,expires_at) values(?,?,?,?::jsonb,?)",
      ref,
      run.get("id"),
      run.get("intentRev"),
      json(snap),
      Timestamp.from(db.now().plusSeconds(1800))
    );
    snap.put("previewRef", ref);
    return snap;
  }

  void propose(Map<String, Object> r, Map<String, Object> b) {
    var id = r.get("id");
    var row = db.one(
      "select * from preview where id=? and run_id=? and intent_rev=? and expires_at>?",
      str(b, "previewRef"),
      id,
      r.get("intentRev"),
      db.time()
    );
    var snap = map(row.get("snapshot"));
    for (String k : List.of("action", "lineId", "quantity", "targetSku"))
      conflict(s(snap, k).equals(s(b, k)));
    var current = calculate(r.get("ownerId"), b, false);
    if (current.containsKey("error") || !same(current, snap)) {
      replan(
        r,
        null,
        s(current, "error").isEmpty() ? "RULE_CHANGED" : s(current, "error")
      );
      return;
    }
    var proposal = id();
    var rev = db.count("select count(*)+1 from proposal where run_id=?", id);
    db.exec(
      "insert into proposal(id,run_id,revision,intent_rev,preview_id,snapshot,status,expires_at,created_at) values(?,?,?,?,?,?::jsonb,'WAIT_CONFIRM',?,?)",
      proposal,
      id,
      rev,
      r.get("intentRev"),
      row.get("id"),
      json(snap),
      Timestamp.from(db.now().plusSeconds(1800)),
      db.time()
    );
    db.message(
      id,
      "AGENT",
      "已核对订单 " +
        snap.get("orderId") +
        "，可以办理" +
        (snap.get("targetSku") == null ? "退货" : "换货") +
        "。请确认下方方案，当前还未占用库存。"
    );
    db.move(id, "WAIT_CONFIRM");
  }

  static boolean same(Map<String, Object> a, Map<String, Object> b) {
    return List.of(
      "action",
      "quantity",
      "originalSku",
      "targetSku",
      "amountFen",
      "policyVersion",
      "reviewRequired",
      "lineId"
    )
      .stream()
      .allMatch(k -> s(a, k).equals(s(b, k)));
  }

  void invalidate(Object run, String reason) {
    var invalid = db.opt(
      "update proposal set status='INVALID',reason=? where run_id=? and status in ('WAIT_CONFIRM','WAIT_REVIEW') returning id",
      reason,
      run
    );
    if (invalid != null) {
      db.event(
        run,
        "proposal.invalidated",
        m("proposalId", invalid.get("id"), "reason", reason)
      );
      db.audit(
        run,
        "system",
        "proposal.invalidated",
        invalid.get("id"),
        m("reason", reason)
      );
    }
  }

  void handoff(Map<String, Object> r, String reason, String pending) {
    var run = r.get("id");
    db.exec(
      "insert into handoff(run_id,summary,evidence,pending,reason,assignee) values(?,(select left(string_agg(content,' / ' order by seq),600) from message where run_id=? and sender='USER'),(select coalesce(jsonb_agg(ref),'[]') from evidence where run_id=? and intent_rev=?),?,?,?) on conflict (run_id) where resolved_at is null do update set pending=excluded.pending,reason=excluded.reason,summary=excluded.summary,evidence=excluded.evidence",
      run,
      run,
      run,
      r.get("intentRev"),
      clean(pending),
      clean(reason),
      r.get("assignee")
    );
    db.message(run, "AGENT", "已转交人工客服。" + clean(pending));
    db.move(run, "HUMAN");
  }

  Map<String, Object> replan(Map<String, Object> r, Object pid, String reason) {
    var run = r.get("id");
    invalidate(run, reason);
    if (reason.equals("REVIEW_EXPIRED")) handoff(
      r,
      reason,
      "复核已超时，需要重新核对申请。"
    );
    else if (r.get("assignee") != null) handoff(
      r,
      reason,
      "原方案已失效，客服将重新核对。"
    );
    else if (reason.equals("EXPIRED")) {
      db.message(run, "AGENT", "方案已过期，请重新说明需求。");
      db.move(run, "WAIT_INPUT");
    } else {
      db.message(
        run,
        "AGENT",
        reason.equals("OUT_OF_STOCK")
          ? "目标商品已售罄，尚未创建换货单。正在查询其他颜色。"
          : "申请条件已变化，原方案已失效，正在重新核对。"
      );
      db.exec(
        "update agent_run set intent_rev=intent_rev+1, budget='{}' where id=?",
        run
      );
      db.move(run, "QUEUED");
    }
    var res = db.receipt(run, "REPLAN");
    res.putAll(m("reason", reason, "invalidated", pid));
    return res;
  }

  Map<String, Object> decide(Actor a, String pid, Map<String, Object> b) {
    check(
      Set.of("stage", "revision", "verdict", "reason").containsAll(b.keySet())
    );
    String stage = str(b, "stage"),
      verdict = str(b, "verdict");
    boolean user = stage.equals("USER");
    check(
      (user || stage.equals("REVIEW")) &&
        Set.of("APPROVE", "REJECT").contains(verdict)
    );
    a.need(user ? "USER" : "REVIEW");
    String reason = clean(
      verdict.equals("REJECT") || !user ? str(b, "reason") : s(b, "reason")
    );
    var run = db
      .one("select run_id from proposal where id=?", pid)
      .get("runId");
    var r = db.one("select * from agent_run where id=? for update", run);
    if (user) a.owner(r);
    else permit(!a.id().equals(r.get("assignee")));
    var p = db.one("select * from proposal where id=? for update", pid);
    String state = user ? "WAIT_CONFIRM" : "WAIT_REVIEW";
    conflict(
      n(b, "revision") == n(p, "revision") &&
        p.get("intentRev").equals(r.get("intentRev")) &&
        p.get("status").equals(state) &&
        r.get("state").equals(state)
    );
    if (!db.now().isBefore(Instant.parse(s(p, "expiresAt")))) return replan(
      r,
      pid,
      user ? "EXPIRED" : "REVIEW_EXPIRED"
    );
    var snap = map(p.get("snapshot"));
    if (verdict.equals("APPROVE")) {
      var current = calculate(r.get("ownerId"), snap, true);
      if (current.containsKey("error") || !same(current, snap)) return replan(
        r,
        pid,
        current.containsKey("error") ? s(current, "error") : "RULE_CHANGED"
      );
    }
    db.exec(
      "insert into decision(proposal_id,stage,actor,verdict,reason,created_at) values(?,?,?,?,?,?)",
      pid,
      stage,
      a.id(),
      verdict,
      reason,
      db.time()
    );
    db.audit(
      run,
      a.id(),
      "proposal." + stage,
      pid,
      m("verdict", verdict, "revision", p.get("revision"), "reason", reason)
    );
    if (verdict.equals("REJECT")) {
      db.exec(
        "update proposal set status='REJECTED',reason=? where id=?",
        reason,
        pid
      );
      if (user) {
        db.message(run, "AGENT", "方案已拒绝，未创建售后单。");
        db.move(run, "CANCELLED");
      } else handoff(r, "REJECTED", "审核未通过，" + reason);
      return db.receipt(run, "REJECTED");
    }
    if (user && Boolean.TRUE.equals(snap.get("reviewRequired"))) {
      db.exec(
        "update proposal set status='WAIT_REVIEW',expires_at=? where id=?",
        Timestamp.from(db.now().plusSeconds(86400)),
        pid
      );
      db.message(
        run,
        "AGENT",
        "已收到确认，等待审核员复核。复核通过后才会建单。"
      );
      db.move(run, "WAIT_REVIEW");
      return db.receipt(run, "PENDING_REVIEW");
    }
    int q = n(snap, "quantity");
    Object sku = snap.get("targetSku");
    if (sku != null) conflict(
      db.exec(
          "update stock set held=held+?,version=version+1 where sku=? and on_hand-held>=?",
          q,
          sku,
          q
        ) ==
        1
    );
    conflict(
      db.exec(
          "update order_line set active=active+?,version=version+1 where id=? and bought-active-done>=?",
          q,
          snap.get("lineId"),
          q
        ) ==
        1
    );
    String ticket =
      "T" + db.one("select nextval('ticket_number') num").get("num");
    db.exec(
      "insert into ticket(id,run_id,proposal_id,owner_id,line_id,action,qty,target_sku,amount_fen,state,created_at,due_at) values(?,?,?,?,?,?,?,?,?,'WAIT_RETURN',?,?)",
      ticket,
      run,
      pid,
      r.get("ownerId"),
      snap.get("lineId"),
      snap.get("action"),
      q,
      sku,
      snap.get("amountFen"),
      db.time(),
      Timestamp.from(db.now().plusSeconds(604800))
    );
    db.exec("update proposal set status='ACCEPTED' where id=?", pid);
    db.exec(
      "update handoff set resolved_at=?,result='用户已确认客服提案' where run_id=? and resolved_at is null",
      db.time(),
      run
    );
    db.message(
      run,
      "AGENT",
      "售后单 " + ticket + " 已创建。请在 7 天内寄回商品，并填写快递单号。"
    );
    db.move(run, "COMPLETED");
    db.event(
      run,
      "ticket.updated",
      m("ticketId", ticket, "state", "WAIT_RETURN")
    );
    return db.receipt(run, "ACCEPTED");
  }
}
