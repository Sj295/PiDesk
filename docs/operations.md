# 运行与维护

[项目首页](../README.md)　[架构](architecture.md)　[评测](evaluation.md)

## 环境与模式

项目在宿主机构建，在 Compose 内运行开发与演示栈。测试和评测的 API、Worker 与模拟器使用宿主机进程，连接各自的数据库和缓存。先执行 `MODEL_MODE=fixture make doctor`，确认工具链、端口与 Docker 服务正常。

| 环境 | 用途 | 入口或命令 |
| --- | --- | --- |
| dev | 本地开发 | `MODEL_MODE=fixture make up`，浏览器访问 127.0.0.1 的 5177 端口 |
| demo | 独立演示 | `MODEL_MODE=fixture make stack`，浏览器访问 127.0.0.1 的 5183 端口 |
| test | 集成和浏览器测试 | `make test`，只对合成数据库执行重置与故障注入 |
| eval | 场景评测和压测 | `make eval SPLIT=dev` 或 `make load`，同一环境的批次互斥 |

`make down`、`make stack-down`、`make down APP_ENV=test` 和 `make down APP_ENV=eval` 分别停止对应环境。所有命令均保留卷。首次启动会初始化空账户表，重复启动保留状态。

每份新克隆首次启动时都会为各环境生成独立的 Compose 项目名，避免误连另一份源码的数据库。标识与凭据一起保存在 `.local/<环境>/credentials`。旧版凭据继续对应原数据卷。多份副本仍使用相同的宿主机端口，切换副本前请先在原目录停止对应环境。

### 模型桩

`MODEL_MODE=fixture` 不调用云端。固定模型桩经过真实的 Pi 工具循环、MCP、业务事务和独立模拟服务，可复现缺货、重试、重复回调等行为。自由对话能力有限。

### 本地模型

在宿主机准备 Ollama 与 `qwen3:4b`，服务地址为 `http://127.0.0.1:11435`。启动前会核对 [模型摘要](../apps/runtime/src/ollama.ts)。本机推理使用原生接口，每次一个任务，模型不会自动下载，也不会回退到云端。

```bash
MODEL_MODE=ollama make eval SPLIT=dev
MODEL_MODE=ollama make eval SPLIT=frozen EVAL_ARGS="--groups full --repeat 1"
```

### 云端模型

百炼兼容接口默认使用 `deepseek-v4.1-flash-1214`。只通过进程环境或自己的密钥管理器提供 `DASHSCOPE_API_KEY`。配置参考 [.env.example](../.env.example)，不自动读取个人配置文件。以下命令会使用云服务，可能计费。

```bash
MODEL_MODE=live make up
make live-contract
```

批量云端评测需要另外设置 `EVAL_COST_LIMIT`。输入、缓存、输出单价按每百万 Token 的人民币金额填写，运行前请核对账户与服务商定价。评测进程在每次请求前预留额度，用量缺失时保守保留。该账本不替代服务商账户限额，也不限制开发页面里的交互聊天。

## 排障

- **端口冲突**　先看 `make doctor`。请停止对应的 PiDesk 环境，不要终止不相关服务。启动开发栈前确认回环地址的 5177 端口可用。
- **任务一直排队**　核对 API 与 Worker 是否就绪、模型模式与凭据是否匹配。使用运营账号在「任务轨迹」查看事件。不要把容器环境和原始日志公开。
- **旧卡不能确认**　检查过期时间、用户是否改口、库存是否变化和当前政策版本。新申请需要用户重新核对。
- **模型不可用**　可切回固定模型桩。排查模型故障时区分服务商错误、工具参数不合法与业务拒绝。
- **退款结果不明**　先按原操作号核对独立模拟账本。客服只能在登记处理意见后恢复原操作的回查。

## 备份与恢复

服务凭据首次生成在本机的私有运行目录。保留数据卷时也要妥善保留对应凭据。备份前停止新写入，并等待在途履约完成。两套数据库分别导出，持续写入时无法保证跨库同一时刻的快照。

```bash
make backup
make verify-backup
```

恢复演练使用新建临时库，检查工单、库存、审批和未决操作汇总，并比对模拟账本记录数。验证后只清理本次临时库。需要实际恢复时，请先在隔离环境还原、验证数据库角色和扩展，核对账本后再切换。
