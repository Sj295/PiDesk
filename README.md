<div align="center">
  <img src="apps/web/public/brand.svg" width="64" alt="PiDesk">
  <h1>PiDesk</h1>
  <p><strong>一个可以追问、等人确认、处理故障的售后 Agent</strong></p>
  <p>Local-first after-sales agent with human approval and recoverable fulfillment.</p>
  <p>
    <a href="LICENSE"><img alt="MIT License" src="https://img.shields.io/badge/license-MIT-087F6B?style=flat-square"></a>
    <img alt="Pi Agent 1.12.0" src="https://img.shields.io/badge/Pi_Agent-1.12.0-305E59?style=flat-square">
    <img alt="Java 21" src="https://img.shields.io/badge/Java-21-31577C?style=flat-square">
    <img alt="Node.js 24" src="https://img.shields.io/badge/Node.js-24-37764E?style=flat-square">
    <a href="docs/evaluation.md"><img alt="100 个中文场景" src="https://img.shields.io/badge/scenarios-100-584A90?style=flat-square"></a>
  </p>
  <p><a href="#快速开始">快速开始</a> · <a href="#体验两笔售后">功能演示</a> · <a href="docs/architecture.md">系统设计</a> · <a href="docs/evaluation.md">评测报告</a> · <a href=".github/CONTRIBUTING.md">参与贡献</a></p>
</div>

> “两件黑色 M 码 T 恤，只换一件 L 码。黑色没货先告诉我其他颜色，另外一件别动。”

PiDesk 核对订单、数量、政策与实时库存，把可执行的方案交给用户确认。若最后一件库存被其他人买走，旧卡立即失效。用户选择新颜色后才能重新试算。换货单创建后，系统继续跟踪寄回、验收和补发，直至签收。

![PiDesk 的消费者工作台，包含会话、退换货入口、订单和政策](docs/images/workspace.png)

## 快速开始

在 macOS 或 Linux 上准备 **JDK 21、Maven 3.9、Node.js 24、npm、Python 3.12、uv、Docker Compose v2.24.4+**，以及 Bash、Make、OpenSSL 和 curl。首次构建需要联网下载依赖和容器镜像。

```bash
git clone https://github.com/Sj295/PiDesk.git
cd PiDesk
MODEL_MODE=fixture make doctor
MODEL_MODE=fixture make up
```

打开 **[本机工作台](http://127.0.0.1:5177)**。首次进入自动选择合成账号 U7，左下角可以切换角色。固定模型桩无需 API Key，适合走通示例、调试状态机或复现异常。停止时执行 `make down`，数据卷保留。

> 所有订单、仓储、物流和支付均为模拟数据。账号切换器仅用于本地演示，请勿部署到公网或输入真实客户信息。使用云模型前请阅读 [数据边界](.github/SECURITY.md)。

## 体验两笔售后

| 换货时改色 | 大额退货复核 |
| --- | --- |
| ![合成订单 O100 换货确认卡](docs/images/exchange.png) | ![合成订单 O200 退款复核卡](docs/images/review.png) |
| 选择「申请换货」。将一件黑色 M 码换为 L 码。若确认前缺货，助手列出有货的同款颜色。选定藏青色后，第二件仍保留。 | 选择「退货退款」。确认夹克退货后切换至 R1，填写理由并复核。切回 U7，在「我的售后」登记寄回单号。 |

可使用合成快递单号 `SF12345678`。模拟仓库会自动验收。退款样例会模拟已入账但响应丢失，系统通过原操作号回查凭证。要稳定复现缺货和网络中断，运行 `make test`，查看 [浏览器测试](e2e/flows.spec.ts)。

<details>
<summary>查看移动端和全部角色</summary>

<img src="docs/images/mobile.png" alt="手机上的售后助手" width="280">

| 身份 | 合成账号 | 可操作内容 |
| --- | --- | --- |
| 消费者 | U7、U8 | 查自己的订单、确认或拒绝方案、填写寄回信息、管理偏好 |
| 客服 | S1、S2 | 领取交接任务、核对证据、重提方案、处理履约异常 |
| 审核员 | R1 | 查看用户确认的版本，复核高金额申请或拒绝并说明原因 |
| 运营 | OP1、OP2 | 分别起草和复核政策、查审计轨迹、对比评测结果 |

</details>

## 一笔申请如何生效

```mermaid
flowchart LR
  U[React 工作台] <-->|REST / SSE| A[Spring Boot]
  W[Pi Worker] -->|领取任务和提交决定| A
  W -->|MCP 查询与试算| A
  W <-->|工具调用| M[模型适配器]
  A --> D[(PostgreSQL + pgvector)]
  A --> C[(Redis)]
  A -->|事务发件箱| S[独立履约模拟器]
  S -->|签名回调| A
  S --> L[(模拟账本)]
```

- **权限**　模型可使用六个查询和试算工具。本地 `submit_result` 绑定同一意图修订下的事实，建单与退款由服务端控制。
- **确认**　提交时重新核对用户、版本、数量和库存。达到 500 元的申请还需要人工复核，复核前不占库存。
- **恢复**　Worker 使用短租约和检查点。旧进程的迟到结果会被拒绝。履约操作使用固定操作号，对重复、乱序和未知响应分别处理。

从 [Pi 工具循环](apps/runtime/src/runtime.ts)、[确认事务](apps/api/src/main/java/cn/pidesk/Orders.java) 和 [履约调度](apps/api/src/main/java/cn/pidesk/Fulfillment.java) 开始阅读。更多细节见 [架构与一致性设计](docs/architecture.md)。

## 测试与评测

| 命令 | 验证范围 |
| --- | --- |
| `make test` | JUnit、Vitest、PostgreSQL 集成、独立 Worker 崩溃恢复、Playwright |
| `make eval SPLIT=dev` | 30 个开发场景，包含 12 条公开主线 |
| `EVAL_LANES=4 make eval SPLIT=frozen` | 70 个冻结场景 × 4 组 × 3 次，默认使用固定模型桩 |
| `make load` | 20 个独立会话持续 10 分钟 |
| `make verify-backup` | 备份业务库与模拟账本，并在临时数据库恢复比对 |

历史 DeepSeek 对照实验按 840 次计划运行，首次通过 820 次。修复并发评测程序、统一复测 C73 后，复核结果为 **831/840**。这组数据衡量受业务规则约束的完整应用。样本范围、其余失败和模型调用次数见 [评测说明](docs/evaluation.md)。

## 模型与部署

固定模型桩、本机 Ollama 和百炼 DeepSeek 共用权限校验与业务服务。Ollama 通过宿主机评测入口使用。若启动终端已有 `DASHSCOPE_API_KEY`，未显式指定模式的开发环境会选择云模型。离线体验请始终指定 `MODEL_MODE=fixture`。

[配置和运行手册](docs/operations.md)　[OpenAPI](contracts/openapi.json)　[工具契约](contracts/schemas/tools.json)　[贡献指南](.github/CONTRIBUTING.md)　[安全说明](.github/SECURITY.md)

## 许可

采用 [MIT License](LICENSE)。界面中的助手和商品配图为项目生成的合成素材。第三方依赖遵循各自的许可证。
