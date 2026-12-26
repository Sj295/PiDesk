package cn.pidesk;

import static cn.pidesk.Data.*;

import java.io.*;
import java.nio.file.*;
import java.util.*;
import org.springframework.core.io.ClassPathResource;
import org.springframework.stereotype.Service;

/** Only aggregate JSON exports cross the boundary from the isolated experiment database. */
@Service
class Reports {

  final Data db;

  Reports(Data db) {
    this.db = db;
  }

  List<Map<String, Object>> summaries() {
    var out = db.list("select * from eval_run order by created_at desc");
    if (testing()) return out;
    var dir = Path.of(
      System.getenv().getOrDefault("EVAL_REPORT_DIR", "evals/reports")
    );
    if (!Files.isDirectory(dir)) return defaults(out);
    try (var files = Files.list(dir)) {
      for (var file : files
        .filter(p ->
          p
            .getFileName()
            .toString()
            .matches(
              "(fixture|live|ollama)-(frozen|dev|extra|reviewed)-[0-9TZ]+[.]json"
            )
        )
        .sorted(Comparator.reverseOrder())
        .limit(25)
        .toList()) {
        if (Files.isSymbolicLink(file) || Files.size(file) > 100000) continue;
        var data = parse(Files.readString(file));
        if (data instanceof List<?> reports) for (Object report : reports) {
          var row = map(report);
          out.add(
            m(
              "id",
              row.get("name"),
              "report",
              row,
              "createdAt",
              Files.getLastModifiedTime(file).toInstant().toString()
            )
          );
        }
      }
    } catch (IOException | Failure ignored) {
      /* A report may still be getting written. */
    }
    return defaults(out);
  }

  private List<Map<String, Object>> defaults(List<Map<String, Object>> rows) {
    // The example contains aggregate metrics only. A local report takes priority.
    if (!rows.isEmpty()) return rows;
    try (
      var input = new ClassPathResource(
        "samples/benchmarks.json"
      ).getInputStream()
    ) {
      for (var item : mapper.readValue(input, List.class)) {
        var data = map(item);
        rows.add(
          m(
            "id",
            str(data, "name"),
            "report",
            data,
            "createdAt",
            "2026-12-26T00:00:00Z"
          )
        );
      }
    } catch (IOException ignored) {
      /* No bundled examples in this build. */
    }
    return rows;
  }
}
