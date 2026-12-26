package cn.pidesk;

import static cn.pidesk.Data.*;

import jakarta.servlet.http.*;
import java.sql.Timestamp;
import java.time.*;
import java.util.*;
import java.util.concurrent.atomic.AtomicBoolean;
import org.springframework.http.*;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

@RestController
@RequestMapping("/api/v1")
class Api {

  final Data db;
  final Orders orders;
  final Knowledge kb;
  final Fulfillment fulfillment;
  final Reports reports;

  Api(
    Data db,
    Orders orders,
    Knowledge kb,
    Fulfillment fulfillment,
    Reports reports
  ) {
    this.reports = reports;
    this.db = db;
    this.orders = orders;
    this.kb = kb;
    this.fulfillment = fulfillment;
  }

  @PostMapping("/sessions")
  Map<String, Object> login(
    HttpServletRequest req,
    @RequestBody Map<String, Object> b
  ) {
    var a = db.one(
      "select id,role,name from account where id=? and enabled",
      str(b, "userId")
    );
    if (req.getSession(false) != null) req.getSession(false).invalidate();
    var session = req.getSession(true);
    var actor = new Actor(s(a, "id"), s(a, "role"), s(a, "name"));
    session.setAttribute("actor", actor);
    session.setAttribute("csrf", id());
    return session(session, actor);
  }

  @GetMapping("/sessions/current")
  Map<String, Object> session(
    HttpSession session,
    @RequestAttribute Actor actor
  ) {
    return m(
      "userId",
      actor.id(),
      "role",
      actor.role(),
      "name",
      actor.name(),
      "shopId",
      "S1",
      "csrf",
      session.getAttribute("csrf"),
      "mode",
      env("MODEL_MODE"),
      "model",
      env("MODEL_PRIMARY"),
      "env",
      env("APP_ENV")
    );
  }

  @DeleteMapping("/sessions/current")
  Map<String, Object> logout(HttpSession session) {
    session.invalidate();
    return m("ok", true);
  }

  static Map<String, Object> page(List<?> rows, Map<String, String> q) {
    int start = Integer.parseInt(q.getOrDefault("cursor", "0")),
      size = Integer.parseInt(q.getOrDefault("limit", "20"));
    check(start >= 0 && size >= 1 && size <= 100);
    int end = Math.min(rows.size(), Math.min(rows.size(), start) + size);
    return m(
      "items",
      rows.subList(Math.min(start, rows.size()), end),
      "nextCursor",
      end < rows.size() ? Integer.toString(end) : null
    );
  }

  Map<String, Object> run(Actor a, String id, boolean lock) {
    var r = db.one(
      "select id,conversation_id,state,owner_id,intent_rev,assignee,version,last_seq,created_at,memory from agent_run where id=?" +
        (lock ? " for update" : ""),
      id
    );
    if (a.is("USER")) a.owner(r);
    else if (a.is("REVIEW")) permit("WAIT_REVIEW".equals(r.get("state")));
    else a.need("SERVICE", "OPS");
    return r;
  }

  Map<String, Object> snapshot(Actor a, String id) {
    var r = run(a, id, false);
    r.put("now", db.now().toString());
    r.put(
      "messages",
      db.list(
        "select sender,seq,content,created_at from message where run_id=? order by seq",
        id
      )
    );
    var proposals = db.list(
      "select id,revision,expires_at,status,reason,created_at,snapshot from proposal where run_id=? order by revision",
      id
    );
    for (var p : proposals) {
      p.putAll(map(p.remove("snapshot")));
      if (
        Set.of("WAIT_CONFIRM", "WAIT_REVIEW").contains(p.get("status"))
      ) r.put("proposal", p);
    }
    r.put("proposals", proposals);
    var ticket = db.opt("select id from ticket where run_id=?", id);
    if (ticket != null) r.put("ticket", fulfillment.ticket(str(ticket, "id")));
    r.put(
      "events",
      db.list(
        "select seq,type,data,created_at from run_event where run_id=? order by seq",
        id
      )
    );
    if (!a.is("USER")) {
      r.put(
        "handoff",
        db.opt(
          "select * from handoff where run_id=? and resolved_at is null",
          id
        )
      );
      r.put(
        "decisions",
        db.list(
          "select d.* from decision d join proposal p on p.id=d.proposal_id where p.run_id=?",
          id
        )
      );
    }
    return r;
  }

  @GetMapping(
    value = "/runs/{id}/events",
    produces = MediaType.TEXT_EVENT_STREAM_VALUE
  )
  SseEmitter events(
    HttpSession session,
    @PathVariable String id,
    @RequestAttribute Actor actor,
    @RequestParam(defaultValue = "0") int after,
    @RequestHeader(value = "Last-Event-ID", required = false) Integer last
  ) {
    run(actor, id, false);
    var stream = new SseEmitter(240000L);
    var done = new AtomicBoolean();
    stream.onCompletion(() -> done.set(true));
    stream.onError(e -> done.set(true));
    stream.onTimeout(() -> done.set(true));
    int lane = EvalLanes.current();
    Thread.startVirtualThread(() -> {
      EvalLanes.scope.set(lane);
      int pos = last == null ? after : Math.max(after, last);
      long beat = System.currentTimeMillis();
      try {
        while (!done.get()) {
          boolean active;
          try {
            active = actor.equals(session.getAttribute("actor"));
          } catch (IllegalStateException invalidated) {
            active = false;
          }
          if (!active) {
            if (done.compareAndSet(false, true)) stream.complete();
            return;
          }
          var events = db.list(
            "select * from run_event where run_id=? and seq>? order by seq limit 100",
            id,
            pos
          );
          for (var item : events) {
            pos = n(item, "seq");
            stream.send(
              SseEmitter.event()
                .id("" + pos)
                .name(s(item, "type"))
                .data(item.get("data"))
            );
          }
          if (System.currentTimeMillis() - beat > 15000) {
            stream.send(SseEmitter.event().comment("heartbeat"));
            beat = System.currentTimeMillis();
          }
          Thread.sleep(350);
        }
      } catch (java.io.IOException | IllegalStateException disconnected) {
        // The servlet container owns completion after a socket failure.
        done.set(true);
      } catch (InterruptedException interrupted) {
        Thread.currentThread().interrupt();
      } catch (Exception e) {
        if (done.compareAndSet(false, true)) stream.completeWithError(e);
      } finally {
        EvalLanes.scope.remove();
      }
    });
    return stream;
  }

  List<Map<String, Object>> queue(Actor a) {
    a.need("SERVICE", "REVIEW");
    var rows = db.list(
      """
       select 'run-'||r.id id,r.id run_id,r.version,r.state,r.assignee,c.title,h.reason,h.pending,p.snapshot,p.expires_at,r.created_at
       from agent_run r join conversation c on c.id=r.conversation_id left join handoff h on h.run_id=r.id and h.resolved_at is null
        left join proposal p on p.run_id=r.id and p.status='WAIT_REVIEW'
       where (r.state='WAIT_REVIEW' and ?) or (r.state in ('HUMAN','FAILED') and ?) order by r.created_at
      """,
      a.is("REVIEW"),
      a.is("SERVICE")
    );
    if (a.is("SERVICE")) rows.addAll(
      db.list(
        "select 'ticket-'||id id,run_id,version,state,assignee,id title,problem reason,created_at from ticket where state='ATTENTION'"
      )
    );
    return rows;
  }

  @GetMapping("/**")
  @Transactional(
    readOnly = true,
    isolation = org.springframework.transaction.annotation.Isolation.REPEATABLE_READ
  )
  Map<String, Object> get(
    HttpServletRequest req,
    @RequestAttribute Actor actor,
    @RequestParam Map<String, String> q
  ) {
    String resource = req.getRequestURI().substring(8);
    if (
      !resource.matches(
        "(conversations(/[^/]+/messages)?|runs/[^/]+|(orders|tickets|policies|traces)(/[^/]+)?|work-items|case-notes|preferences|metrics|evaluations)"
      )
    ) throw missing();
    String[] path = resource.split("/");
    var a = actor;
    String id = path.length > 1 ? path[1] : "";
    switch (path[0]) {
      case "conversations":
        a.need("USER");
        if (id.isEmpty()) return page(
          db.list(
            "select distinct on (c.updated_at,c.id) c.id,c.title,c.updated_at,r.id run_id,r.state from conversation c join agent_run r on r.conversation_id=c.id where c.owner_id=? order by c.updated_at desc,c.id,r.created_at desc",
            a.id()
          ),
          q
        );
        a.owner(db.one("select owner_id from conversation where id=?", id));
        return page(
          db.list(
            "select m.*,r.state from message m join agent_run r on r.id=m.run_id where m.conversation_id=? order by m.seq",
            id
          ),
          q
        );
      case "runs":
        return snapshot(a, id);
      case "orders": {
        a.need("USER");
        var list = orders
          .lines(a.id(), id, q.getOrDefault("keyword", ""))
          .stream()
          .filter(
            x ->
              s(x, "orderedAt").compareTo(q.getOrDefault("from", "")) >= 0 &&
              s(x, "orderedAt")
                .substring(0, 10)
                .compareTo(q.getOrDefault("to", "9999")) <=
              0
          )
          .toList();
        if (!id.isEmpty() && list.isEmpty()) throw missing();
        return page(list, q);
      }
      case "tickets":
        a.need("USER", "SERVICE");
        if (!id.isEmpty()) {
          var t = fulfillment.ticket(id);
          if (a.is("USER")) a.owner(t);
          return t;
        }
        return page(
          db.list(
            "select t.*,p.snapshot from ticket t join proposal p on p.id=t.proposal_id where t.owner_id=? or ? order by t.created_at desc,t.id desc",
            a.id(),
            a.is("SERVICE")
          ),
          q
        );
      case "work-items":
        return page(
          queue(a)
            .stream()
            .filter(
              x ->
                (!q.containsKey("state") ||
                  s(x, "state").equals(q.get("state"))) &&
                (!q.containsKey("assignee") ||
                  s(x, "assignee").equals(q.get("assignee")))
            )
            .toList(),
          q
        );
      case "policies": {
        var list = db.list(
          "select * from policy_version where (status='PUBLISHED' or ?) and (id=? or ?='') order by revision desc",
          a.is("OPS"),
          id,
          id
        );
        if (!id.isEmpty()) {
          if (list.isEmpty()) throw missing();
          return list.getFirst();
        }
        return page(list, q);
      }
      case "preferences":
        a.need("USER");
        return page(
          db.list(
            "select key,value,expires_at,source from preference where owner_id=? and expires_at>?",
            a.id(),
            db.time()
          ),
          q
        );
      case "case-notes":
        a.need("SERVICE", "OPS");
        return page(
          db.list("select * from case_note order by created_at desc"),
          q
        );
      case "traces":
        a.need("OPS", "REVIEW", "SERVICE");
        if (id.isEmpty()) {
          a.need("OPS");
          return page(
            db.list(
              "select r.id,r.state,r.created_at,c.title from agent_run r join conversation c on c.id=r.conversation_id order by r.created_at desc"
            ),
            q
          );
        }
        run(a, id, false);
        return page(
          db.list("select * from audit_log where run_id=? order by seq", id),
          q
        );
      case "evaluations":
        a.need("OPS");
        return page(reports.summaries(), q);
      case "metrics":
        a.need("OPS");
        return db.one(
          """
           select count(*) total,count(*) filter(where state='COMPLETED') completed,count(*) filter(where state='WAIT_REVIEW') reviews,
           count(*) filter(where lease_until<now()) expired,(select count(*) from outbox) pending,
           (select max(extract(epoch from now()-next_at)) from outbox) oldest,
           (select percentile_cont(0.95) within group(order by (details->>'durationMs')::float) from audit_log where action='model') p95,
           (select count(*) from audit_log where action='model' and details->>'error' is not null) model_errors,
           (select count(*) from audit_log where action='model') model_calls from agent_run
          """
        );
      default:
        throw missing();
    }
  }

  @RequestMapping(
    value = "/**",
    method = { RequestMethod.POST, RequestMethod.PUT, RequestMethod.DELETE }
  )
  ResponseEntity<?> write(
    HttpServletRequest req,
    @RequestAttribute Actor actor,
    @RequestBody(required = false) Map<String, Object> body
  ) {
    var b = body == null ? m() : body;
    var path = req.getRequestURI().substring(8);
    if (
      !path.matches(
        "(runs(/[^/]+/(messages|cancel))?|proposals/[^/]+/decisions|tickets/[^/]+/(shipments|cancel)|work-items/[^/]+/(claim|resolve)|preferences/[^/]+|policies(/[^/]+/publish)?|case-notes(/[^/]+/review)?)"
      )
    ) throw missing();
    var parts = path.split("/");
    var result = db.once(
      actor.id(),
      req.getMethod() + path,
      req.getHeader("Idempotency-Key"),
      b,
      () -> mutate(actor, req.getMethod(), parts, b)
    );
    return ResponseEntity.status(
      path.equals("runs") || path.endsWith("/messages") ? 202 : 200
    ).body(result);
  }

  Map<String, Object> mutate(
    Actor a,
    String method,
    String[] path,
    Map<String, Object> b
  ) {
    String id = path.length > 1 ? path[1] : "",
      op = path.length > 2 ? path[2] : "";
    if (!path[0].equals("preferences")) check(method.equals("POST"));
    switch (path[0]) {
      case "runs":
        return intent(a, id, op, b);
      case "proposals":
        check(op.equals("decisions"));
        return orders.decide(a, id, b);
      case "tickets":
        check(Set.of("cancel", "shipments").contains(op));
        return fulfillment.user(a, id, op, b);
      case "work-items":
        return work(a, id, op, b);
      case "preferences":
        a.need("USER");
        check(Set.of("color", "size").contains(id));
        if (method.equals("DELETE")) db.exec(
          "delete from preference where owner_id=? and key=?",
          a.id(),
          id
        );
        else {
          check(
            method.equals("PUT") &&
              Boolean.TRUE.equals(b.get("consent")) &&
              str(b, "value").length() < 24
          );
          db.exec(
            "insert into preference(owner_id,key,value,source,expires_at) values(?,?,?,'本人授权',?) on conflict(owner_id,key) do update set value=excluded.value,expires_at=excluded.expires_at",
            a.id(),
            id,
            clean(str(b, "value")),
            Timestamp.from(db.now().plus(Duration.ofDays(90)))
          );
        }
        return m("ok", true);
      case "policies":
        if (id.isEmpty()) return kb.draft(a, b);
        check(op.equals("publish"));
        return kb.publish(a, id, b);
      case "case-notes":
        if (id.isEmpty()) {
          a.need("SERVICE");
          id = id();
          var ticket = db.one(
            "select id from ticket where id=? and state='CLOSED'",
            str(b, "ticketId")
          );
          db.exec(
            "insert into case_note(id,ticket_id,body,author,review_state,revision) values(?,?,?,?,'DRAFT',?)",
            id,
            ticket.get("id"),
            clean(str(b, "body")),
            a.id(),
            kb.active().get("revision")
          );
        } else {
          a.need("OPS");
          check(
            op.equals("review") &&
              Set.of("APPROVED", "REJECTED").contains(str(b, "verdict"))
          );
          conflict(
            db.exec(
                "update case_note set reviewer=?,review_state=? where id=? and review_state='DRAFT' and author<>?",
                a.id(),
                str(b, "verdict"),
                id,
                a.id()
              ) ==
              1
          );
        }
        db.audit(null, a.id(), "case." + op, id, m());
        return m("id", id);
      default:
        throw missing();
    }
  }

  Map<String, Object> intent(
    Actor a,
    String run,
    String op,
    Map<String, Object> b
  ) {
    a.need("USER");
    if (run.isEmpty()) {
      String text = clean(str(b, "text")),
        c = s(b, "conversationId"),
        t = s(b, "ticketId");
      run = id();
      if (c.isEmpty()) {
        c = id();
        db.exec(
          "insert into conversation(id,owner_id,title) values(?,?,?)",
          c,
          a.id(),
          text.substring(0, Math.min(36, text.length()))
        );
      } else a.owner(db.one("select owner_id from conversation where id=?", c));
      if (!t.isBlank()) a.owner(
        db.one("select owner_id from ticket where id=?", t)
      );
      db.exec(
        "insert into agent_run(id,conversation_id,owner_id,linked_ticket) values(?,?,?,?)",
        run,
        c,
        a.id(),
        t.isBlank() ? null : t
      );
      db.message(run, "USER", text);
      db.event(run, "run.queued", m("state", "QUEUED"));
    } else {
      var r = run(a, run, true);
      String state = s(r, "state");
      if (op.equals("cancel")) {
        if (state.equals("COMPLETED")) return db.receipt(run, "EXISTING");
        version(r, b);
        conflict(!state.equals("CANCELLED"));
        orders.invalidate(run, "CANCELLED");
        db.move(run, "CANCELLED");
      } else {
        check(op.equals("messages"));
        conflict(
          n(r, "intentRev") == n(b, "expectedIntentRev") &&
            !Set.of("COMPLETED", "CANCELLED", "FAILED").contains(state)
        );
        orders.invalidate(run, "INTENT_CHANGED");
        db.message(run, "USER", str(b, "text"));
        db.exec(
          "update agent_run set intent_rev=intent_rev+1,attempts=0,budget='{}' where id=?",
          run
        );
        if (state.equals("HUMAN") || r.get("assignee") != null) {
          db.exec(
            "update handoff set pending=? where run_id=? and resolved_at is null",
            clean(str(b, "text")),
            run
          );
          db.move(run, "HUMAN");
        } else db.move(run, "QUEUED");
      }
    }
    var receipt = db.receipt(run, "OK");
    receipt.put("eventsUrl", "/api/v1/runs/" + run + "/events");
    return receipt;
  }

  Map<String, Object> work(
    Actor a,
    String id,
    String op,
    Map<String, Object> b
  ) {
    a.need("SERVICE");
    boolean ticket = id.startsWith("ticket-");
    check(ticket || id.startsWith("run-"));
    String table = ticket ? "ticket" : "agent_run";
    String obj = id.substring(id.indexOf('-') + 1);
    var r = db.one("select * from " + table + " where id=? for update", obj);
    version(r, b);
    conflict(
      ticket
        ? "ATTENTION".equals(r.get("state"))
        : Set.of("HUMAN", "FAILED").contains(r.get("state"))
    );
    String run = ticket ? str(r, "runId") : obj;
    if (op.equals("claim")) {
      conflict(r.get("assignee") == null);
      db.exec(
        "update " + table + " set assignee=?,version=version+1 where id=?",
        a.id(),
        obj
      );
      if (!ticket) {
        db.exec(
          "update handoff set assignee=? where run_id=? and resolved_at is null",
          a.id(),
          run
        );
        if ("FAILED".equals(r.get("state"))) orders.handoff(
          db.one("select * from agent_run where id=?", run),
          "FAILED",
          "请核对运行失败原因。"
        );
      }
    } else {
      check(op.equals("resolve"));
      permit(a.id().equals(r.get("assignee")));
      String reason = clean(str(b, "reason"));
      if (ticket) fulfillment.resume(r, reason);
      else {
        switch (str(b, "action")) {
          case "ANSWER" -> {
            db.message(run, "SERVICE", reason);
            db.move(run, "COMPLETED");
          }
          case "AGENT", "RETRY" -> {
            db.exec(
              "update agent_run set assignee=null,attempts=0,budget='{}',intent_rev=intent_rev+1 where id=?",
              run
            );
            db.move(run, "QUEUED");
          }
          case "PROPOSE" -> {
            var plan = orders.preview(r, map(b.get("params")));
            require(
              !plan.containsKey("error"),
              422,
              "NOT_ELIGIBLE",
              "无法试算，请核对明细、数量和库存"
            );
            orders.propose(r, plan);
          }
          default -> throw bad();
        }
        if (!"PROPOSE".equals(b.get("action"))) db.exec(
          "update handoff set result=?,resolved_at=? where run_id=? and resolved_at is null",
          reason,
          db.time(),
          run
        );
      }
    }
    db.audit(
      run,
      a.id(),
      "work." + op,
      id,
      m("action", b.get("action"), "reason", clean(s(b, "reason")))
    );
    return db.receipt(run, "OK");
  }
}
