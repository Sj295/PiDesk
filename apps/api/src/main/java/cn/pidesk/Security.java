package cn.pidesk;

import static cn.pidesk.Data.*;

import jakarta.servlet.*;
import jakarta.servlet.http.*;
import java.io.*;
import java.time.Duration;
import java.util.*;
import java.util.concurrent.ConcurrentHashMap;
import org.springframework.context.annotation.*;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.http.ResponseEntity;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.security.web.authentication.AnonymousAuthenticationFilter;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.filter.OncePerRequestFilter;

record Actor(String id, String role, String name) {
  boolean is(String... roles) {
    return Arrays.asList(roles).contains(role);
  }

  void need(String... roles) {
    permit(is(roles));
  }

  void owner(Map<String, Object> r) {
    if (!id.equals(r.get("ownerId"))) throw missing();
  }
}

@Configuration
class Security {

  final StringRedisTemplate redis;
  final Data db;
  final Map<String, Integer> buckets = new ConcurrentHashMap<>();

  Security(StringRedisTemplate redis, Data db) {
    this.redis = redis;
    this.db = db;
  }

  boolean limited(String who) {
    String key =
      "pidesk:" +
      env("APP_ENV") +
      ":" +
      who +
      ":" +
      System.currentTimeMillis() / 60000;
    try {
      Long n = redis.opsForValue().increment(key);
      if (n == 1) redis.expire(key, Duration.ofSeconds(65));
      return n > (testing() ? 200000 : 240);
    } catch (Exception e) {
      if (buckets.size() > 5000) buckets.clear();
      return buckets.merge(key, 1, Integer::sum) > 90;
    }
  }

  @Bean
  SecurityFilterChain chain(HttpSecurity http) throws Exception {
    return http
      .csrf(c -> c.disable())
      .requestCache(c -> c.disable())
      .logout(c -> c.disable())
      .addFilterBefore(
        new OncePerRequestFilter() {
          @Override
          protected void doFilterInternal(
            HttpServletRequest r,
            HttpServletResponse out,
            FilterChain next
          ) throws IOException, ServletException {
            String path = r.getRequestURI(),
              auth = r.getHeader("Authorization"),
              origin = r.getHeader("Origin");
            int lane;
            try {
              lane = EvalLanes.authenticated(
                r.getHeader("X-Eval-Lane"),
                r.getHeader("X-Eval-Link")
              );
              if (path.startsWith("/api/v1/")) {
                if (!r.getMethod().equals("GET")) {
                  permit(
                    origin == null ||
                      origin.equals("http://" + r.getHeader("Host")) ||
                      origin.equals("https://" + r.getHeader("Host"))
                  );
                  permit(!"cross-site".equals(r.getHeader("Sec-Fetch-Site")));
                  require(
                    r.getContentType() != null &&
                      r.getContentType().startsWith("application/json") &&
                      r.getContentLengthLong() < 64000,
                    400,
                    "BAD_BODY",
                    "请提交有效的 JSON 请求"
                  );
                }
                var session = r.getSession(false);
                var a = session == null
                  ? null
                  : (Actor) session.getAttribute("actor");
                if (
                  !(path.equals("/api/v1/sessions") &&
                    r.getMethod().equals("POST"))
                ) {
                  require(a != null, 401, "UNAUTHENTICATED", "请重新登录");
                  if (!r.getMethod().equals("GET")) permit(
                    Objects.equals(
                      session.getAttribute("csrf"),
                      r.getHeader("X-CSRF-Token")
                    )
                  );
                  r.setAttribute("actor", a);
                }
                if (limited(a == null ? r.getRemoteAddr() : a.id())) {
                  out.setHeader("Retry-After", "60");
                  throw new Failure(429, "RATE_LIMIT", "操作频繁，请稍后再试");
                }
              } else if (path.startsWith("/test/")) {
                if (!testing()) throw missing();
                permit(("Bearer " + env("EVAL_SECRET")).equals(auth));
              } else if (
                path.equals("/mcp") || path.startsWith("/internal/runs/")
              ) {
                permit(
                  origin == null &&
                    ("Bearer " + env("WORKER_SECRET")).equals(auth)
                );
                if (path.equals("/mcp")) permit(r.getHeader("X-Lease") != null);
              } else if (
                !path.equals("/actuator/health") &&
                !path.equals("/actuator/prometheus") &&
                !path.equals("/internal/callbacks/simulator")
              ) throw missing();
            } catch (Failure f) {
              out.setStatus(f.status);
              out.setContentType("application/json;charset=UTF-8");
              out.getWriter().write(json(f.body()));
              return;
            }
            try {
              EvalLanes.scope.set(lane);
              next.doFilter(r, out);
            } finally {
              EvalLanes.scope.remove();
            }
          }
        },
        AnonymousAuthenticationFilter.class
      )
      .authorizeHttpRequests(a -> a.anyRequest().permitAll())
      .build();
  }
}

@RestControllerAdvice
class Errors {

  @ExceptionHandler(Failure.class)
  ResponseEntity<?> handle(Failure f, HttpServletRequest req) {
    if (f.status == 403 || f.status == 404) {
      var a = (Actor) req.getAttribute("actor");
      if (a != null) db.audit(
        null,
        a.id(),
        "denied",
        req.getMethod(),
        m("code", f.code)
      );
    }
    return ResponseEntity.status(f.status).body(f.body());
  }

  final Data db;

  Errors(Data db) {
    this.db = db;
  }

  @ExceptionHandler(
    {
      IllegalArgumentException.class,
      org.springframework.http.converter.HttpMessageNotReadableException.class,
      java.time.DateTimeException.class,
      org.springframework.web.bind.ServletRequestBindingException.class,
    }
  )
  ResponseEntity<?> invalid() {
    return ResponseEntity.badRequest().body(bad().body());
  }

  @ExceptionHandler(
    org.springframework.web.context.request.async
      .AsyncRequestNotUsableException.class
  )
  void disconnected() {}

  @ExceptionHandler(Exception.class)
  ResponseEntity<?> fail(Exception e) {
    System.err.println(
      "request failed " +
        trace() +
        " " +
        e.getClass().getSimpleName() +
        " " +
        Arrays.stream(e.getStackTrace())
          .filter(f -> f.getClassName().startsWith("cn.pidesk"))
          .findFirst()
          .orElse(null)
    );
    return ResponseEntity.status(503).body(
      new Failure(503, "UNAVAILABLE", "暂时无法处理，请核对最新进度").body()
    );
  }
}
