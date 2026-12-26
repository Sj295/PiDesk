package cn.pidesk;

import static cn.pidesk.Data.*;

import java.time.*;
import java.util.*;
import java.util.regex.*;
import org.springframework.boot.*;
import org.springframework.core.io.ClassPathResource;
import org.springframework.jdbc.datasource.DataSourceUtils;
import org.springframework.jdbc.datasource.init.ScriptUtils;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service
class Knowledge implements ApplicationRunner {

  final Data db;

  Knowledge(Data db) {
    this.db = db;
  }

  @Override
  public void run(ApplicationArguments args) {
    EvalLanes.each(() -> db.tx.executeWithoutResult(s -> initialize()));
  }

  private void initialize() {
    check("256".equals(System.getenv().getOrDefault("EMBEDDING_DIM", "256")));
    check(
      Set.of("zh-bigram-256", "off").contains(
        System.getenv().getOrDefault("EMBEDDING_MODEL", "zh-bigram-256")
      )
    );
    db.exec(
      "insert into environment(name,fixed_at) values (?,?::timestamptz) on conflict do nothing",
      env("APP_ENV"),
      testing() ? "2026-12-26T02:00:00Z" : null
    );
    if (
      !env("APP_ENV").equals(db.one("select name from environment").get("name"))
    ) throw new IllegalStateException("禁止跨环境访问");
    seed();
  }

  void seed() {
    if (db.count("select count(*) from account") > 0) return;
    ScriptUtils.executeSqlScript(
      DataSourceUtils.getConnection(db.jdbc.getDataSource()),
      new ClassPathResource("seed.sql")
    );
    index("P3", str(active(), "markdown"));
  }

  Map<String, Object> active() {
    return db.one(
      "select * from policy_version where status='PUBLISHED' and starts_at<=? and (ends_at is null or ends_at>?)",
      db.time(),
      db.time()
    );
  }

  static Set<String> words(String text) {
    String v = text.toLowerCase().replaceAll("[^\\p{L}\\d]", "");
    Set<String> result = new HashSet<>();
    for (int i = 0; i < v.length() - 1; i++) result.add(v.substring(i, i + 2));
    if (v.length() == 1) result.add(v);
    return result;
  }

  static String normalizeTerms(String raw) {
    return raw
      .replaceAll("调换|换码|换色|更换", "换货")
      .replaceAll("退钱|退回|退掉", "退货")
      .replaceAll("审核|审批", "复核");
  }

  static String embed(String raw) {
    float[] x = new float[256];
    String normalized = normalizeTerms(raw);
    for (var w : words(normalized)) x[Math.floorMod(w.hashCode(), x.length)]++;
    if (normalized.length() < 2) x[0]++;
    return Arrays.toString(x);
  }

  void index(String id, String markdown) {
    Set<String> seen = new HashSet<>();
    for (String block : markdown.split("(?m)(?=^# )")) {
      Matcher h = Pattern.compile(
        "^# ([A-Z]{2}[0-9]{2})\\s+(.+)$",
        Pattern.DOTALL
      ).matcher(block.strip());
      require(h.matches(), 422, "FORMAT", "条款需以 # EX07 等编号开头");
      String code = h.group(1),
        body = h.group(2).strip();
      check(seen.add(code) && body.length() <= 500);
      db.exec(
        "insert into clause(policy_id,clause_id,action,body,embedding) values(?,?,?,?,?::vector)",
        id,
        code,
        code.startsWith("EX")
          ? "EXCHANGE"
          : code.startsWith("RE")
            ? "RETURN"
            : "BOTH",
        body,
        embed(body)
      );
    }
    require(
      seen.containsAll(Set.of("EX07", "RE07", "RV01")),
      422,
      "MISSING_CLAUSE",
      "必须包含 EX07、RE07、RV01"
    );
  }

  static void validateRuleText(String markdown, int hours, int threshold) {
    for (String block : markdown.split("(?m)(?=^# )")) {
      boolean window =
        block.startsWith("# EX07 ") || block.startsWith("# RE07 ");
      boolean review = block.startsWith("# RV01 ");
      if (!window && !review) continue;
      var matcher = Pattern.compile(
        window ? "([0-9]+)\\s*小时" : "([0-9]+(?:[.][0-9]{1,2})?)\\s*元"
      ).matcher(block);
      boolean matched = false;
      while (matcher.find()) {
        var value = new java.math.BigDecimal(matcher.group(1));
        var expected = window
          ? java.math.BigDecimal.valueOf(hours)
          : java.math.BigDecimal.valueOf(threshold, 2);
        require(
          value.compareTo(expected) == 0,
          422,
          "INCONSISTENT",
          "请核对每一条的时限和复核金额"
        );
        matched = true;
      }
      require(
        matched,
        422,
        "MISSING_RULE",
        "退换货条款需分别标明小时数，复核条款需标明金额"
      );
    }
  }

  Map<String, Object> draft(Actor a, Map<String, Object> b) {
    a.need("OPS");
    String id = id(),
      md = clean(str(b, "markdown"));
    int hours = n(b, "windowHours"),
      threshold = n(b, "reviewFen");
    check(hours >= 1 && hours <= 168 && threshold > 0 && threshold <= 50000);
    validateRuleText(md, hours, threshold);
    db.exec(
      "insert into policy_version(id,status,author,window_hours,review_fen,markdown,source) values(?,'DRAFT',?,?,?,?,?)",
      id,
      a.id(),
      hours,
      threshold,
      md,
      clean(str(b, "source"))
    );
    index(id, md);
    db.audit(null, a.id(), "policy.draft", id, m());
    return m("id", id);
  }

  Map<String, Object> publish(Actor a, String id, Map<String, Object> b) {
    a.need("OPS");
    db.jdbc.execute("lock table policy_version in share row exclusive mode");
    var draft = db.one("select * from policy_version where id=?", id);
    permit(!a.id().equals(draft.get("author")));
    conflict("DRAFT".equals(draft.get("status")));
    db.exec(
      "update policy_version set status='ARCHIVED',ends_at=? where status='PUBLISHED'",
      db.time()
    );
    db.exec(
      "update policy_version set status='PUBLISHED',reviewer=?,starts_at=? where id=?",
      a.id(),
      db.time(),
      id
    );
    db.audit(
      null,
      a.id(),
      "policy.publish",
      id,
      m("reason", clean(str(b, "reason")))
    );
    return active();
  }

  List<Map<String, Object>> search(
    String query,
    String action,
    String category,
    Object run
  ) {
    if (!category.isBlank() && !category.equals("服饰")) return List.of();
    var p = active();
    String id = str(p, "id");
    var rows = db.list(
      "select clause_id,body,action from clause where policy_id=? and (action='BOTH' or action=? or ?='') order by clause_id",
      id,
      action,
      action
    );
    // Keep original terms and add the same domain synonyms as the vector path.
    var q = words(query);
    q.addAll(words(normalizeTerms(query)));
    Map<Object, Double> scores = new HashMap<>();
    var lexical = rows
      .stream()
      .sorted(
        Comparator.<Map<String, Object>>comparingInt(
          x ->
            Collections.frequency(List.of(x.get("action")), action) * 4 +
            (int) words(s(x, "body")).stream().filter(q::contains).count()
        ).reversed()
      )
      .filter(
        x ->
          !Collections.disjoint(words(s(x, "body")), q) ||
          x.get("action").equals(action)
      )
      .limit(10)
      .toList();
    for (int i = 0; i < lexical.size(); i++) scores.put(
      lexical.get(i).get("clauseId"),
      1.0 / (61 + i)
    );
    if (
      !"off".equals(System.getenv("EMBEDDING_MODEL")) &&
      "full".equals(
        db.one("select experiment from environment").get("experiment")
      )
    ) {
      var vector = db.list(
        "select clause_id from clause where policy_id=? and (action='BOTH' or action=? or ?='') order by embedding <=> ?::vector limit 10",
        id,
        action,
        action,
        embed(query)
      );
      for (int i = 0; i < vector.size(); i++) scores.merge(
        vector.get(i).get("clauseId"),
        1.0 / (61 + i),
        Double::sum
      );
    } else db.audit(run, "worker", "policy.keyword", id, m());
    return rows
      .stream()
      .filter(x -> scores.containsKey(x.get("clauseId")))
      .sorted(Comparator.comparingDouble(x -> -scores.get(x.get("clauseId"))))
      .limit(3)
      .map(x -> {
        x.put("version", p.get("revision"));
        x.put(
          "effective",
          Instant.parse(s(p, "startsAt"))
            .atZone(ZoneId.of("Asia/Shanghai"))
            .toLocalDate()
            .toString()
        );
        x.put("source", p.get("source"));
        return x;
      })
      .toList();
  }
}
