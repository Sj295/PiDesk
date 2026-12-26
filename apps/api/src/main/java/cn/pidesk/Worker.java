package cn.pidesk;

import static cn.pidesk.Data.*;

import java.util.*;
import org.springframework.http.ResponseEntity;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/internal/runs")
class Worker {

  final Data db;
  final Tools tools;
  final Orders orders;

  Worker(Data db, Tools tools, Orders orders) {
    this.db = db;
    this.tools = tools;
    this.orders = orders;
  }

  @PostMapping("/claim")
  @Transactional
  ResponseEntity<?> claim(@RequestBody Map<String, Object> b) {
    var r = db.opt(
      """
       update agent_run set epoch=epoch+1,worker=?,lease_token=?,lease_until=now()+interval '45 seconds',state='RUNNING',version=version+1,
        wakes=wakes+case when attempts=0 then 1 else 0 end,trace_id=?
       where id=(select id from agent_run where state='QUEUED' and next_at<=now() and (not (select paused from environment) or ?)
         order by next_at limit 1 for update skip locked) returning *
      """,
      str(b, "worker"),
      id(),
      trace(),
      testing() && "probe".equals(b.get("worker"))
    );
    if (r == null) return ResponseEntity.noContent().build();
    var run = r.get("id");
    if (n(r, "wakes") > 5) {
      orders.handoff(r, "WAKE_LIMIT", "已达到自动处理次数上限。");
      return ResponseEntity.noContent().build();
    }
    db.event(run, "run.started", m("state", "RUNNING"));
    var out = pick(
      r,
      "id",
      "worker",
      "leaseToken",
      "intentRev",
      "epoch",
      "budget",
      "memory",
      "linkedTicket",
      "traceId"
    );
    out.put(
      "experiment",
      db.one("select experiment from environment").get("experiment")
    );
    out.put("tools", tools.tools.keySet());
    out.put(
      "messages",
      db.list(
        "select sender,content,seq from message where run_id=? order by seq",
        run
      )
    );
    out.put(
      "history",
      db.list(
        "select sender,content from (select seq,sender,content from message where conversation_id=? and run_id<>? order by seq desc limit 6) prior order by seq",
        r.get("conversationId"),
        run
      )
    );
    out.put(
      "checkpoint",
      db.opt(
        "select snapshot,last_seq from run_checkpoint where run_id=? and intent_rev=? order by epoch desc limit 1",
        run,
        r.get("intentRev")
      )
    );
    out.put(
      "preferences",
      db.list(
        "select key,value from preference where owner_id=? and expires_at>?",
        r.get("ownerId"),
        db.time()
      )
    );
    out.put(
      "cases",
      db.list(
        "select body from case_note where review_state='APPROVED' and revision=(select revision from policy_version where status='PUBLISHED') order by updated_at desc limit 2"
      )
    );
    return ResponseEntity.ok(out);
  }

  @PostMapping("/{run}/{op}")
  @Transactional
  Map<String, Object> action(
    @PathVariable String run,
    @PathVariable String op,
    @RequestBody Map<String, Object> b
  ) {
    if (op.equals("finish")) {
      // Serialize on the run before looking up a replay. The original finish
      // commits a receipt and clears its lease in the same transaction.
      String submissionId = str(b, "submissionId");
      var locked = db.opt(
        "select id from agent_run where id=? for update",
        run
      );
      require(locked != null, 409, "STALE_LEASE", "任务已更新");
      var old = db.opt(
        "select run_id, fingerprint, response from submission where id=?",
        submissionId
      );
      if (old != null) {
        conflict(
          run.equals(old.get("runId")) &&
            fingerprint(b).equals(old.get("fingerprint"))
        );
        return map(old.get("response"));
      }
    }
    var r = tools.leased(str(b, "leaseToken"));
    conflict(
      run.equals(r.get("id")) &&
        n(r, "epoch") == n(b, "epoch") &&
        n(r, "intentRev") == n(b, "intentRev") &&
        r.get("worker").equals(b.get("worker"))
    );
    switch (op) {
      case "heartbeat" -> db.exec(
        "update agent_run set lease_until=now()+interval '45 seconds' where id=?",
        run
      );
      case "events" -> {
        var event = pick(
          b,
          "model",
          "skill",
          "durationMs",
          "toolCallId",
          "tool",
          "input",
          "output",
          "cache",
          "stop",
          "error",
          "retries",
          "cost",
          "reason"
        );
        db.audit(run, "worker", str(b, "type"), run, event);
      }
      case "checkpoints" -> {
        var budget = pick(
          map(b.get("budget")),
          "calls",
          "rounds",
          "tokens",
          "elapsed"
        );
        var snapshot = pick(b, "evidence", "memory", "pairs", "budget");
        db.exec(
          "insert into run_checkpoint(run_id,epoch,intent_rev,snapshot,last_seq) values(?,?,?,?::jsonb,?) on conflict(run_id,epoch) do update set snapshot=excluded.snapshot,last_seq=excluded.last_seq",
          run,
          r.get("epoch"),
          r.get("intentRev"),
          json(snapshot),
          r.get("lastSeq")
        );
        db.exec(
          "update agent_run set memory=?::jsonb,budget=?::jsonb where id=?",
          json(b.getOrDefault("memory", m())),
          json(budget),
          run
        );
      }
      case "finish" -> {
        tools.finish(r, map(b.get("decision")));
        var receipt = db.receipt(run, "SAVED");
        db.exec(
          "insert into submission(id,run_id,epoch,fingerprint,response) values(?,?,?,?,?::jsonb)",
          b.get("submissionId"),
          run,
          r.get("epoch"),
          fingerprint(b),
          json(receipt)
        );
        return receipt;
      }
      default -> throw missing();
    }
    return m("ok", true);
  }

  @Scheduled(fixedDelay = 10000, initialDelay = 15000)
  void sweepAll() {
    EvalLanes.each(() -> db.tx.executeWithoutResult(st -> sweep()));
  }

  @Transactional
  public void sweep() {
    for (var r : db.list(
      "select * from agent_run where state='RUNNING' and lease_until<=now() limit 50 for update skip locked"
    )) {
      Object run = r.get("id");
      if (
        db.count("select count(*) from ticket where run_id=?", run) > 0
      ) db.move(run, "COMPLETED");
      else if (n(r, "attempts") >= 2) {
        db.message(run, "AGENT", "自动恢复未成功，需要客服核查。");
        db.move(run, "FAILED");
      } else {
        db.exec("update agent_run set attempts=attempts+1 where id=?", run);
        db.move(run, "QUEUED");
      }
    }
    for (var r : db.list(
      "select r.*,p.id pid from agent_run r join proposal p on p.run_id=r.id where p.status in ('WAIT_CONFIRM','WAIT_REVIEW') and p.expires_at<=? for update of r skip locked",
      db.time()
    ))
      orders.replan(
        r,
        r.get("pid"),
        r.get("state").equals("WAIT_CONFIRM") ? "EXPIRED" : "REVIEW_EXPIRED"
      );
    db.exec("delete from preference where expires_at<=?", db.time());
  }
}
