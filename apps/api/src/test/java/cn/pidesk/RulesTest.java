package cn.pidesk;

import static cn.pidesk.Data.*;
import static org.junit.jupiter.api.Assertions.*;

import java.util.*;
import org.junit.jupiter.api.Test;

class RulesTest {

  @Test
  void compareSemanticFields() {
    var a = m(
      "quantity",
      1,
      "amountFen",
      12900,
      "targetSku",
      "N-L",
      "policyVersion",
      3,
      "stockVersion",
      1
    );
    var b = new HashMap<>(a);
    b.put("stockVersion", 2);
    assertTrue(Orders.same(a, b));
    b.put("quantity", 2);
    assertFalse(Orders.same(a, b));
    b.put("quantity", 1);
    b.put("policyVersion", 4);
    assertFalse(Orders.same(a, b));
  }

  @Test
  void forbiddenDecisionFields() {
    var schema = Tools.load("decision");
    var decision = m(
      "kind",
      "ANSWER",
      "text",
      "查询结果",
      "evidence",
      List.of("order:ref")
    );
    Tools.validate(schema, decision);
    decision.put("actor", "R1");
    assertThrows(Failure.class, () -> Tools.validate(schema, decision));
    assertThrows(Failure.class, () ->
      Tools.validate(
        map(Tools.load("tools").get("preview_action")),
        m("action", "RETURN", "lineId", "L1", "quantity", 0)
      )
    );
  }

  @Test
  void logRedactionAndRequestFingerprint() {
    assertFalse(clean("我的地址：合成示例街道").contains("合成示例街道"));
    String phone = "19" + "0".repeat(9);
    assertFalse(clean("我的手机" + phone).contains(phone));
    assertEquals(
      fingerprint(m("k", 1, "z", 2)),
      fingerprint(m("z", 2, "k", 1))
    );
    assertNotEquals(fingerprint(m("k", 1)), fingerprint(m("k", "1")));
  }

  @Test
  void policyVector() {
    assertEquals(256, Knowledge.embed("尺码规则").split(",").length);
    assertTrue(Knowledge.words("申请换货").contains("换货"));
  }
}
