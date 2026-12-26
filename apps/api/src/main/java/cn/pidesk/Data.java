package cn.pidesk;

import com.fasterxml.jackson.databind.*;
import java.nio.charset.StandardCharsets;
import java.security.*;
import java.sql.Timestamp;
import java.time.*;
import java.util.*;
import java.util.function.Supplier;
import org.postgresql.util.PGobject;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;
import org.springframework.transaction.support.TransactionTemplate;

class Failure extends RuntimeException {

  final int status;
  final String code;

  Failure(int status, String code, String message) {
    super(message);
    this.code = code;
    this.status = status;
  }

  Map<String, Object> body() {
    return Data.m(
      "code",
      code,
      "message",
      getMessage(),
      "traceId",
      Data.trace(),
      "retryable",
      status == 503 || status == 429
    );
  }
}

@Component
class Data {

  final JdbcTemplate jdbc;
  final TransactionTemplate tx;

  Data(JdbcTemplate jdbc, TransactionTemplate tx) {
    this.jdbc = jdbc;
    this.tx = tx;
  }

  static final ObjectMapper mapper = new ObjectMapper().configure(
    SerializationFeature.ORDER_MAP_ENTRIES_BY_KEYS,
    true
  );

  static String id() {
    return UUID.randomUUID().toString();
  }

  static String trace() {
    return Optional.ofNullable(org.slf4j.MDC.get("traceId")).orElseGet(
      Data::id
    );
  }

  static String env(String k) {
    String v = System.getenv(k);
    if (v == null || v.isBlank()) throw new IllegalStateException("缺少 " + k);
    return v;
  }

  static boolean testing() {
    return Set.of("test", "eval").contains(env("APP_ENV"));
  }

  static Map<String, Object> m(Object... args) {
    Map<String, Object> result = new LinkedHashMap<>();
    for (int i = 0; i < args.length; i += 2) result.put(
      (String) args[i],
      args[i + 1]
    );
    return result;
  }

  static Map<String, Object> pick(Map<String, Object> map, String... keys) {
    var out = m();
    for (String k : keys) if (map.containsKey(k)) out.put(k, map.get(k));
    return out;
  }

  @SuppressWarnings("unchecked")
  static Map<String, Object> map(Object o) {
    if (o instanceof Map<?, ?>) return (Map<String, Object>) o;
    throw bad();
  }

  static String json(Object o) {
    try {
      return mapper.writeValueAsString(o);
    } catch (Exception e) {
      throw new IllegalArgumentException(e);
    }
  }

  static Object parse(String s) {
    try {
      return mapper.readValue(s, Object.class);
    } catch (Exception e) {
      throw bad();
    }
  }

  static String s(Map<String, Object> o, String k) {
    return Objects.toString(o.get(k), "");
  }

  static String str(Map<String, Object> o, String k) {
    String v = s(o, k).trim();
    require(
      o.get(k) instanceof String && !v.isEmpty() && v.length() <= 1500,
      422,
      "INVALID_FIELD",
      "请检查 " + k
    );
    return v;
  }

  static int n(Map<String, Object> o, String k) {
    Object v = o.get(k);
    if (v instanceof Integer number) return number;
    if (
      v instanceof Long number &&
      number >= Integer.MIN_VALUE &&
      number <= Integer.MAX_VALUE
    ) return number.intValue();
    // No narrowing of fractional, over-sized or string-valued quantities and revisions.
    throw bad();
  }

  // Apply the same filter before persistence, handoff and model context assembly.
  // These heuristics reduce accidental disclosure. The sandbox uses synthetic data.
  private static final java.util.regex.Pattern PRIVATE_TEXT =
    java.util.regex.Pattern.compile(
      "(?iu)(?:authorization|proxy-authorization|cookie)\\s*[:：=]\\s*[^，。\\r\\n]+" +
        "|(?:bearer\\s+|(?:token|password|secret|api[_ -]?key|密码|密钥|口令|验证码)\\s*(?:[:：=]|为|是)\\s*|sk-|gh[pousr]_|github_pat_)[^，。\\s]+" +
        "|(?:\\+?86[ -]?)?1[3-9]\\d[ -]?\\d{4}[ -]?\\d{4}" +
        "|(?<!\\d)\\d{17}[\\dx](?!\\d)" +
        "|[\\w.+-]+@[\\w.-]+|(?:住址|地址|收件人|姓名)[^，。\\r\\n]*" +
        "|(?:/(?:Users|home)/|[a-z]:\\\\Users\\\\)[^，。\\s]+"
    );

  static String clean(String v) {
    return PRIVATE_TEXT.matcher(v).replaceAll("[已隐藏]");
  }

  static String money(long fen) {
    return String.format(Locale.ROOT, "%.2f", fen / 100.0);
  }

  static Failure bad() {
    return new Failure(422, "INVALID", "参数不符合要求");
  }

  static Failure missing() {
    return new Failure(404, "NOT_FOUND", "未找到该记录");
  }

  static void require(boolean ok, int status, String code, String msg) {
    if (!ok) throw new Failure(status, code, msg);
  }

  static void check(boolean ok) {
    if (!ok) throw bad();
  }

  static void conflict(boolean ok) {
    require(ok, 409, "CONFLICT", "内容已变更，请刷新后重新核对");
  }

  static void permit(boolean ok) {
    require(ok, 403, "FORBIDDEN", "无权执行此操作");
  }

  static void version(Map<String, Object> row, Map<String, Object> b) {
    conflict(n(row, "version") == n(b, "expectedVersion"));
  }

  static String fingerprint(Object o) {
    try {
      return HexFormat.of().formatHex(
        MessageDigest.getInstance("SHA-256").digest(
          json(o).getBytes(StandardCharsets.UTF_8)
        )
      );
    } catch (Exception e) {
      throw new IllegalStateException(e);
    }
  }

  static String camel(String k) {
    return java.util.regex.Pattern.compile("_([a-z])")
      .matcher(k)
      .replaceAll(r -> r.group(1).toUpperCase());
  }

  static Object value(Object o) {
    if (o instanceof Timestamp t) return t.toInstant().toString();
    if (
      o instanceof PGobject pg && pg.getType().startsWith("json")
    ) return parse(pg.getValue());
    return o;
  }

  List<Map<String, Object>> list(String sql, Object... args) {
    return jdbc.query(
      sql,
      (rs, i) -> {
        var row = m();
        for (int j = 1; j <= rs.getMetaData().getColumnCount(); j++) row.put(
          camel(rs.getMetaData().getColumnLabel(j)),
          value(rs.getObject(j))
        );
        return row;
      },
      args
    );
  }

  Map<String, Object> opt(String sql, Object... args) {
    return list(sql, args).stream().findFirst().orElse(null);
  }

  Map<String, Object> one(String sql, Object... args) {
    var r = opt(sql, args);
    if (r == null) throw missing();
    return r;
  }

  int exec(String sql, Object... args) {
    return jdbc.update(sql, args);
  }

  int count(String sql, Object... args) {
    return jdbc.queryForObject(sql, Integer.class, args);
  }

  Instant now() {
    return jdbc
      .queryForObject(
        "select coalesce(fixed_at,now()) from environment",
        Timestamp.class
      )
      .toInstant();
  }

  Timestamp time() {
    return Timestamp.from(now());
  }

  void audit(
    Object run,
    Object who,
    Object action,
    Object object,
    Object details
  ) {
    exec(
      "insert into audit_log(trace_id,run_id,actor,action,object_id,details) values (?,?,?,?,?,?::jsonb)",
      trace(),
      run,
      who,
      action,
      object,
      json(details)
    );
  }

  void event(Object run, String type, Map<String, Object> data) {
    var row = one(
      "update agent_run set last_seq=last_seq+1 where id=? returning last_seq",
      run
    );
    data.put("runId", run);
    exec(
      "insert into run_event(run_id,seq,type,data) values(?,?,?,?::jsonb)",
      run,
      row.get("lastSeq"),
      type,
      json(data)
    );
  }

  void message(Object run, String sender, String text) {
    exec(
      "insert into message(run_id,conversation_id,sender,content,created_at) select id,conversation_id,?,?,? from agent_run where id=?",
      sender,
      clean(text),
      time(),
      run
    );
    exec(
      "update conversation set updated_at=now() where id=(select conversation_id from agent_run where id=?)",
      run
    );
  }

  void move(Object run, String state) {
    var before = one("select state from agent_run where id=? for update", run);
    if ("CANCELLED".equals(state)) {
      exec(
        "update handoff set result='用户已撤销本次申请',resolved_at=? where run_id=? and resolved_at is null",
        time(),
        run
      );
    }
    exec(
      "update agent_run set state=?,version=version+1,worker=null,lease_token=null,lease_until=null,next_at=now() where id=?",
      state,
      run
    );
    audit(
      run,
      "system",
      "run.state",
      run,
      m("from", before.get("state"), "to", state)
    );
    event(
      run,
      switch (state) {
        case "WAIT_REVIEW" -> "review.pending";
        case "WAIT_INPUT" -> "input.required";
        case "WAIT_CONFIRM" -> "proposal.ready";
        case "COMPLETED", "CANCELLED" -> "run.ended";
        default -> "run.updated";
      },
      m("state", state)
    );
  }

  Map<String, Object> receipt(Object run, String outcome) {
    var v = one(
      "select r.id run_id,r.state,r.last_seq,r.intent_rev,r.version,r.conversation_id,t.id ticket_id from agent_run r left join ticket t on t.run_id=r.id where r.id=?",
      run
    );
    v.put("outcome", outcome);
    return v;
  }

  Map<String, Object> once(
    String actor,
    String route,
    String key,
    Object body,
    Supplier<Map<String, Object>> action
  ) {
    require(
      key != null && key.matches("[a-zA-Z0-9_.:-]{1,128}"),
      400,
      "KEY_REQUIRED",
      "缺少有效请求键"
    );
    var fp = fingerprint(body);
    return tx.execute(status -> {
      if (
        exec(
          "insert into request_log(actor,route,request_key,fingerprint) values(?,?,?,?) on conflict do nothing",
          actor,
          route,
          key,
          fp
        ) ==
        0
      ) {
        var row = one(
          "select fingerprint,response from request_log where actor=? and route=? and request_key=?",
          actor,
          route,
          key
        );
        require(
          row.get("fingerprint").equals(fp),
          409,
          "KEY_REUSED",
          "请求键已用于不同内容"
        );
        return map(row.get("response"));
      }
      var result = action.get();
      exec(
        "update request_log set response=?::jsonb where actor=? and route=? and request_key=?",
        json(result),
        actor,
        route,
        key
      );
      return result;
    });
  }
}
