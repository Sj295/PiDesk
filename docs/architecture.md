# 架构与一致性设计

[项目首页](../README.md)　[部署](operations.md)　[验证方法](evaluation.md)

## 分开管理对话、执行和履约

| 对象 | 使用周期 | 记录什么 |
| --- | --- | --- |
| 会话 | 多次对话 | 用户可见的消息和标题 |
| 任务 | 一次诉求，可被多次唤醒 | 意图修订、租约、检查点、证据和预算 |
| 方案 | 一次可确认的试算 | 原明细、目标 SKU、数量、金额、政策版本和有效期 |
| 售后单 | 受理后到履约结束 | 物流、验收、退款或补发、异常凭证 |

任务完成可能表示查询已答复，也可能表示已建单。前端通过 SSE 订阅有序业务事件，刷新后从快照和最后的事件序号继续。正式支付、仓储和物流均不在项目范围内。

## 缺货时如何处理

```mermaid
sequenceDiagram
  actor U as 消费者
  participant A as Java API
  participant W as Pi Worker
  participant D as PostgreSQL
  U->>A: 两件黑色 M 码只换一件 L 码
  A->>D: 创建任务
  W->>A: 领取租约，查询订单、政策与库存
  W->>A: 回交试算与证据
  A-->>U: 第 1 版确认卡，尚未占库存
  U->>A: 确认
  A->>D: 重新检查发现缺货，作废原方案
  W->>A: 重查库存，询问是否接受藏青色
  U->>A: 接受藏青色
  W->>A: 基于新修订再次试算
  A-->>U: 第 2 版确认卡
  U->>A: 确认，附同一操作的请求键
  A->>D: 同一事务写入占用、工单、事件和回执
  A-->>U: 售后单号
```

确认时按任务、方案、明细和库存的顺序复核，签收时间窗口为左闭右开的 168 小时。申请金额用人民币分计算。卡片 30 分钟有效，达到 50,000 分时转人工复核，复核窗口为 24 小时。旧修订不能创建新单。当前库存或政策失效会保存失效原因并触发重新规划。

## 工具边界

[Pi 运行时](../apps/runtime/src/runtime.ts) 每次领取创建新的 Agent，在当前任务中维护事实。执行前比较 [固定工具定义](../contracts/schemas/tools.json) 与 MCP 发现结果，再按技能、任务授权和当前业务条件缩小可用参数。调用前校验模型原始参数，避免隐式类型转换掩盖错误。

- `search_orders`、`get_order_detail`、`get_ticket` 只返回本人范围内的事实。
- `search_policy` 和 `check_inventory` 读取有效政策、变体和可用量。
- `preview_action` 保存试算快照。Java 提交时还会核对当前条件。
- 本地 `submit_result` 只可单独提交。Worker 把 ANSWER、ASK、PROPOSE 或 HANDOFF 与当轮证据绑定，由 Java 再次校验。服务端拥有确认、复核和履约权限。

政策检索先限制生效范围，再取中文双字词项和 256 维特征哈希向量各自的前 10 条结果，按倒数排名融合，去重后取前三条。哈希向量适合离线演示，面对陌生的同义表达仍可能漏召回。政策草稿由不同运营人员起草和发布。

## 执行和恢复

Java 用短事务和 `SKIP LOCKED` 分派任务。Worker 持有 45 秒租约，每 15 秒续租。用户改口改变 `intentRev`，重新领取改变 `epoch`，卡片自身带 `revision`。旧 Worker 无权写入新修订。恢复从检查点读取预算和摘要，库存与政策重新查询。

一次唤醒上限为 8 次模型尝试、20 次工具尝试、32,000 个 Token 和 90 秒主动时间。任务最多自动唤醒 5 次。模型调用前先预留估算输入与输出额度。工具尝试在 Pi 开始事件计数，包含校验失败的尝试。最后检查点写入失败时，候选结果不能作为成功决定提交。

## 三个容易混淆的标识

| 边界 | 标识 | 重复请求的行为 |
| --- | --- | --- |
| 用户写操作 | Idempotency-Key | 同主体、路径、请求键和内容返回已保存结果。不同内容返回冲突 |
| Worker 提交 | submissionId | 锁住任务后查回执，首个提交清理租约后重试仍能读回原结果 |
| 异步履约 | opKey | 支付或仓储超时先查原操作。仅明确未受理时用原号重试 |

发件箱与工单事务一起提交，模拟器在独立数据库按操作号记账。回调验证签名和时间窗口，登记事件后再检查状态、金额和物流。提前到达的签收事件等待后续步骤补齐。回执矛盾或回查耗尽时转交客服。只有寄回前的撤销才释放预留。出库时同时扣减预留与在手量。

## 源码导航

[任务与租约](../apps/api/src/main/java/cn/pidesk/Worker.java)　[订单与审批](../apps/api/src/main/java/cn/pidesk/Orders.java)　[知识检索](../apps/api/src/main/java/cn/pidesk/Knowledge.java)　[履约调度](../apps/api/src/main/java/cn/pidesk/Fulfillment.java)　[独立账本](../apps/simulator/index.mjs)　[存储约束](../apps/api/src/main/resources/db/migration/V1__desk.sql)
