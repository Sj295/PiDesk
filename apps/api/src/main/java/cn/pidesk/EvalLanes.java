package cn.pidesk;

import static cn.pidesk.Data.*;

import com.zaxxer.hikari.HikariDataSource;
import java.util.*;
import java.util.function.Supplier;
import org.flywaydb.core.Flyway;
import org.springframework.boot.autoconfigure.condition.ConditionalOnExpression;
import org.springframework.context.annotation.*;
import org.springframework.jdbc.datasource.lookup.AbstractRoutingDataSource;

/** Eval-only databases. A connection never changes its target or search path. */
@Configuration
@ConditionalOnExpression("'${pidesk.env}' == 'eval' and ${EVAL_LANES:1} > 1")
class EvalLanes {

  static final int count = "eval".equals(System.getenv("APP_ENV"))
    ? Integer.parseInt(System.getenv().getOrDefault("EVAL_LANES", "1"))
    : 1;
  static final ThreadLocal<Integer> scope = ThreadLocal.withInitial(() -> 0);

  static int current() {
    return scope.get();
  }

  static <T> T in(int lane, Supplier<T> job) {
    int old = current();
    try {
      check(lane >= 0 && lane < count);
      scope.set(lane);
      return job.get();
    } finally {
      scope.set(old);
    }
  }

  static void each(Runnable op) {
    for (int i = 0; i < count; i++) in(i, () -> {
      op.run();
      return null;
    });
  }

  static int authenticated(String lane, String guard) {
    if (lane == null || lane.equals("0")) return 0;
    permit(
      count > 1 && env("EVAL_LINK").equals(guard) && lane.matches("[0-9]{1,2}")
    );
    int i = Integer.parseInt(lane);
    permit(i < count);
    return i;
  }

  static final class Pools
    extends AbstractRoutingDataSource
    implements AutoCloseable {

    @Override
    protected Object determineCurrentLookupKey() {
      return current();
    }

    @Override
    public void close() {
      for (var pool : getResolvedDataSources().values())
        ((HikariDataSource) pool).close();
    }
  }

  @Bean
  Pools evaluationDataSource() {
    check(count >= 2 && count <= 16 && env("DATABASE_URL").endsWith("/desk"));
    var byLane = new HashMap<Object, Object>();
    for (int i = 0; i < count; i++) {
      var pool = new HikariDataSource();
      pool.setJdbcUrl(env("DATABASE_URL") + (i == 0 ? "" : "_eval_" + i));
      pool.setUsername("pidesk");
      pool.setPassword(env("API_PASSWORD"));
      pool.setMaximumPoolSize(4);
      pool.setMinimumIdle(1);
      if (i > 0) Flyway.configure().dataSource(pool).load().migrate();
      byLane.put(i, pool);
    }
    var routing = new Pools();
    routing.setTargetDataSources(byLane);
    routing.setLenientFallback(false);
    return routing;
  }
}
