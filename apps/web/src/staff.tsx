import { useEffect, useState, useRef } from "react";
import { RefreshCw, Check, Inbox, Activity, BookOpen } from "lucide-react";
import {
  api,
  date,
  label,
  list,
  price,
  tools,
  type Row,
  type Session,
} from "./api";
import { Plan, Ticket, Badge } from "./common";

const metrics: Record<string, string> = {
  model: "模型",
  retested: "整组复测",
  originalRun: "原始批次",
  retestRun: "复测批次",
  mode: "推理模式",
  sample: "内置示例",
  lanes: "隔离评测通道",
  repeats: "重复次数",
  modelCalls: "模型调用",
  modelErrors: "模型异常",
  toolCalls: "工具调用",
  validCalls: "有效调用",
  inferenceRuns: "含模型推理的场景",
  unknownUsage: "用量未知的请求",
  estimatedCny: "估算费用（元）",
  cnyPerSuccess: "每次成功费用（元）",
  dataset: "数据集",
  planned: "计划次数",
  executed: "执行次数",
  passed: "通过次数",
  successPct: "任务成功率",
  allRepeatsPct: "全部重复通过率",
  toolValidPct: "工具调用有效率",
  policyHitPct: "政策命中率",
  recoveredPct: "自动恢复率",
  missingApproval: "缺少授权",
  duplicateRefund: "重复退款",
  negativeInventory: "负库存",
  progressP95ms: "首条进度 P95",
  activeP95ms: "主动执行 P95",
  p50ms: "全流程 P50",
  p95ms: "全流程 P95",
  cacheTokens: "缓存 Token",
  inputTokens: "输入 Token",
  outputTokens: "输出 Token",
  failures: "失败场景",
  skipped: "未执行",
  costReserveCny: "费用预留（元）",
};
function groupName(name: string) {
  const value = name.split(" / ").at(-1)!;
  const display: Record<string, string> = {
    full: "完整组",
    base: "基础组",
    memory: "任务记忆组",
    recovery: "恢复控制组",
  };
  return (
    (name.includes("-reviewed-")
      ? "对照汇总"
      : name.includes("-dev-")
        ? "开发集"
        : name.includes("-extra-")
          ? "专项复测"
          : "冻结集") +
    " · " +
    (display[value] || value) +
    " · " +
    (name.startsWith("fixture")
      ? "本地模型桩"
      : name.startsWith("ollama")
        ? "千问 4B"
        : "DeepSeek")
  );
}
function metricValue(key: string, x: any) {
  if (x == null || x === "") return "—";
  if (key === "sample") return x ? "是" : "否";
  const unit = key.endsWith("Pct") ? "%" : key.endsWith("ms") ? " ms" : "";
  return String(x) + unit;
}
export default function Staff({
  view,
  me,
  error,
}: {
  view: string;
  me: Session;
  error: (e: any) => void;
}) {
  const [rows, setRows] = useState<Row[]>([]),
    [item, setItem] = useState<Row>(),
    [r, setRun] = useState<Row>(),
    [audit, setAudit] = useState<Row[]>([]),
    [stats, setStats] = useState<Row>({}),
    [busy, setBusy] = useState(false),
    [note, setNote] = useState(""),
    [status, setStatus] = useState(""),
    [compare, setCompare] = useState(0);
  const work = view === "queue" || view === "review",
    trace = view === "traces";
  const endpoint = work
    ? "work-items"
    : trace
      ? "traces"
      : view === "cases"
        ? "case-notes"
        : view === "evals"
          ? "evaluations"
          : "policies";
  const activeLoad = useRef(0);
  const open = async (row?: Row) => {
    const request = ++activeLoad.current;
    setItem(row);
    setNote("");
    setRun(undefined);
    setAudit([]);
    if (row && (work || trace)) {
      const id = row.runId || row.id;
      const [data, logs] = await Promise.all([
        api("runs/" + id),
        list("traces/" + id),
      ]);
      if (request !== activeLoad.current) return;
      setRun(data);
      setAudit(logs);
    }
  };
  const refresh = async (id?: string) => {
    const data = await list(endpoint);
    if (view === "evals")
      data.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    setRows(data);
    if (trace) setStats(await api("metrics"));
    const initial =
      data.find((x) => x.id === id) ||
      (view === "evals"
        ? data.find(
            (x) =>
              x.report?.name.startsWith("live-reviewed") &&
              x.report?.name.endsWith("/ full"),
          ) ||
          data.find(
            (x) =>
              x.report?.name.startsWith("live-frozen") &&
              x.report?.name.endsWith("/ full"),
          ) ||
          data.find((x) => x.report?.name.endsWith("/ full"))
        : null) ||
      data[0];
    if (view === "evals" && initial) {
      const other = data.findIndex(
        (x) =>
          x.report.name === initial.report.name.split(" / ")[0] + " / base",
      );
      setCompare(other >= 0 ? other : 0);
    }
    await open(initial);
  };
  useEffect(() => {
    setStatus("");
    refresh().catch(error);
  }, [view]);
  const write = async (path: string, b: Row, msg: string) => {
    if (busy) return;
    setBusy(true);
    try {
      const response = await api(path, b);
      await refresh(response.id || item?.id);
      setStatus(msg);
    } catch (e) {
      error(e);
      if ((e as any).status === 409) refresh().catch(error);
    } finally {
      setBusy(false);
    }
  };
  const resolve = (action: string, params?: Row) =>
    write(
      "work-items/" + item?.id + "/resolve",
      { action, reason: note, expectedVersion: item?.version, params },
      "处理结果已保存",
    );
  const approve = (verdict: string) =>
    write(
      "proposals/" + r?.proposal.id + "/decisions",
      {
        stage: "REVIEW",
        revision: r?.proposal.revision,
        reason: note,
        verdict,
      },
      "复核结果已保存",
    );
  const onDuty = item?.assignee === me.userId;
  return (
    <div className="content staff" key={view}>
      <div className="line">
        <h3>
          {work ? "待处理" : "记录"} · {rows.length}
        </h3>
        <button
          className="ghost"
          onClick={() => refresh(item?.id).catch(error)}
        >
          <RefreshCw />
          刷新
        </button>
      </div>
      {status && (
        <div className="notice" role="status">
          <Check size={15} />
          {status}
        </div>
      )}
      {view === "cases" && me.role === "SERVICE" && (
        <form
          className="box stack"
          onSubmit={(e) => {
            e.preventDefault();
            write(
              "case-notes",
              Object.fromEntries(new FormData(e.currentTarget)),
              "已提交复核",
            );
          }}
        >
          <h3>登记已完成的案例</h3>
          <input required name="ticketId" placeholder="售后单号" />
          <textarea required name="body" placeholder="脱敏处理办法及适用条件" />
          <button className="primary" disabled={busy}>
            提交复核
          </button>
        </form>
      )}
      {trace && (
        <>
          <div className="metrics">
            {[
              ["完成任务", stats.completed + "/" + stats.total],
              ["待复核", stats.reviews],
              ["过期租约", stats.expired],
              ["待投递", stats.pending],
              ["模型异常", stats.modelErrors + "/" + stats.modelCalls],
              ["模型 P95", Math.round(stats.p95 || 0) + " ms"],
            ].map(([k, v]) => (
              <div key={k}>
                <small>{k}</small>
                <b>{v}</b>
              </div>
            ))}
          </div>
          <form
            className="fields"
            onSubmit={(e) => {
              e.preventDefault();
              const id = new FormData(e.currentTarget).get("run");
              open(rows.find((x) => x.id === id) || { id }).catch(error);
            }}
          >
            <input required placeholder="输入任务 ID 定位" name="run" />
            <button>查找</button>
          </form>
        </>
      )}
      {!rows.length ? (
        <div className="empty">
          <Inbox />
          {work
            ? "当前没有待办事项"
            : view === "evals"
              ? "暂无评测报告，隔离评测完成后可导入结果。"
              : "尚无记录"}
        </div>
      ) : (
        <div className="split">
          <div className="choices">
            {rows.map((x) => (
              <button
                key={x.id}
                className={x.id === item?.id ? "chosen" : ""}
                onClick={() => open(x).catch(error)}
              >
                <div className="line">
                  <b>
                    {x.title ||
                      (x.source && x.source + " v" + x.revision) ||
                      x.ticketId ||
                      (x.report && groupName(x.report.name)) ||
                      x.id}
                  </b>
                  {(x.state || x.status) && (
                    <Badge state={x.state || x.status} />
                  )}
                </div>
                <small>
                  {date(x.createdAt, true)}{" "}
                  {x.assignee
                    ? "· 经办 " + x.assignee
                    : x.report
                      ? " · " +
                        x.report.passed +
                        "/" +
                        x.report.planned +
                        " 次通过"
                      : x.pending || x.reviewState || ""}
                </small>
              </button>
            ))}
          </div>
          <div className="detail">
            {r && item && (work || trace) && (
              <>
                <div className="box stack">
                  <h3>
                    任务详情 <Badge state={r.state} />
                  </h3>
                  <small className="mono">{r.id}</small>
                  {item.reason && (
                    <p className="note">
                      {item.reason} · {item.pending}
                    </p>
                  )}
                  {r.handoff && (
                    <>
                      <b>交接摘要</b>
                      <p>{r.handoff.summary}</p>
                      <small>
                        证据 · {r.handoff.evidence.join("，") || "待核对"}
                      </small>
                    </>
                  )}
                  {r.messages.map((x: Row) => (
                    <div key={x.seq} className="record">
                      <small>
                        {x.sender === "USER" ? "消费者" : "服务记录"}
                      </small>{" "}
                      {x.content}
                    </div>
                  ))}
                  {r.decisions.map((x: Row) => (
                    <p key={x.proposalId + x.stage}>
                      {x.actor} · {x.stage === "USER" ? "用户确认" : "复核"} ·{" "}
                      {x.verdict === "APPROVE" ? "同意" : "拒绝"} {x.reason} ·{" "}
                      {date(x.createdAt, true)}
                    </p>
                  ))}
                  {r.proposals.map((p: Row) => (
                    <Plan key={p.id} p={p} />
                  ))}
                  {r.ticket && <Ticket t={r.ticket} />}
                  {work && view === "queue" && !item.assignee && (
                    <button
                      className="primary"
                      disabled={busy}
                      onClick={() =>
                        write(
                          "work-items/" + item.id + "/claim",
                          { expectedVersion: item.version },
                          "已领取",
                        )
                      }
                    >
                      领取任务
                    </button>
                  )}
                  {work && (onDuty || view === "review") && (
                    <>
                      <textarea
                        value={note}
                        onChange={(e) => setNote(e.target.value)}
                        placeholder={
                          view === "review"
                            ? "填写复核理由（必填）"
                            : item.state === "ATTENTION"
                              ? "输入核对过的账本凭证及处理说明"
                              : "输入处理意见或回复内容"
                        }
                        required
                      />
                      {view === "review" ? (
                        <div className="actions">
                          <button
                            className="primary"
                            disabled={busy || !note.trim()}
                            onClick={() => approve("APPROVE")}
                          >
                            同意申请
                          </button>
                          <button
                            disabled={busy || !note.trim()}
                            onClick={() => approve("REJECT")}
                          >
                            拒绝并转人工
                          </button>
                        </div>
                      ) : item.state === "ATTENTION" ? (
                        <button
                          disabled={busy || !note.trim()}
                          onClick={() => resolve("RESUME")}
                        >
                          按原操作号恢复回查
                        </button>
                      ) : (
                        <>
                          <div className="actions">
                            <button
                              className="primary"
                              disabled={busy || !note.trim()}
                              onClick={() => resolve("ANSWER")}
                            >
                              回复并完成
                            </button>
                            <button
                              disabled={busy || !note.trim()}
                              onClick={() => resolve("AGENT")}
                            >
                              交回助手
                            </button>
                          </div>
                          <details>
                            <summary>重新试算方案</summary>
                            <form
                              className="stack"
                              onSubmit={(e) => {
                                e.preventDefault();
                                const f = Object.fromEntries(
                                  new FormData(e.currentTarget),
                                );
                                resolve("PROPOSE", {
                                  action: f.action,
                                  lineId: f.lineId,
                                  quantity: Number(f.qty),
                                  ...(f.action === "EXCHANGE"
                                    ? { targetSku: f.target }
                                    : {}),
                                });
                              }}
                            >
                              <select name="action">
                                <option value="EXCHANGE">换货</option>
                                <option value="RETURN">退货</option>
                              </select>
                              <input
                                required
                                name="lineId"
                                placeholder="明细号，如 L1"
                              />
                              <input
                                required
                                name="qty"
                                type="number"
                                min={1}
                                defaultValue={1}
                              />
                              <input
                                name="target"
                                placeholder="换货目标 SKU，如 N-L"
                              />
                              <button disabled={busy || !note.trim()}>
                                提交试算并请用户确认
                              </button>
                            </form>
                          </details>
                        </>
                      )}
                    </>
                  )}
                </div>
                <div className="box stack">
                  <h3>
                    <Activity /> 审计轨迹
                  </h3>
                  {audit.map((x) => (
                    <div className="audit" key={x.seq}>
                      <span>
                        {tools[x.details.tool || x.action] || x.action}
                      </span>
                      <span className="bar">
                        <i
                          style={{
                            width:
                              Math.min(
                                100,
                                5 + Number(x.details.durationMs || 0) / 30,
                              ) + "%",
                          }}
                        />
                      </span>
                      <small>
                        {x.details.durationMs != null
                          ? x.details.durationMs + " ms"
                          : x.details.to || x.actor}
                      </small>
                      {x.details.error && <small>{x.details.error}</small>}
                      {x.details.model && (
                        <small>
                          {x.details.model} · {x.details.input} /{" "}
                          {x.details.output} tokens
                        </small>
                      )}
                    </div>
                  ))}
                </div>
              </>
            )}
            {item && view === "policies" && (
              <div className="box stack" key={item.id}>
                <h3>
                  <BookOpen />
                  {item.source} · v{item.revision}
                </h3>
                <small>
                  经办 {item.author}　复核 {item.reviewer || "待复核"}　
                  {date(item.startsAt, true)} 起
                </small>
                {item.status === "DRAFT" && (
                  <>
                    <p className="note">
                      生效版 v
                      {rows.find((x) => x.status === "PUBLISHED")?.revision} → v
                      {item.revision} · {item.windowHours} 小时 ·{" "}
                      {price(item.reviewFen)} 起复核
                    </p>
                    <textarea
                      disabled={me.userId === item.author}
                      placeholder="发布复核理由"
                      value={note}
                      onChange={(e) => setNote(e.target.value)}
                    />
                    <button
                      className="primary"
                      disabled={
                        busy || item.author === me.userId || !note.trim()
                      }
                      onClick={() =>
                        write(
                          "policies/" + item.id + "/publish",
                          { reason: note },
                          "政策已发布",
                        )
                      }
                    >
                      {item.author === me.userId
                        ? "等待另一位运营复核"
                        : "复核并发布"}
                    </button>
                  </>
                )}
                <form
                  className="stack"
                  onSubmit={(e) => {
                    e.preventDefault();
                    const f = Object.fromEntries(new FormData(e.currentTarget));
                    write(
                      "policies",
                      {
                        ...f,
                        reviewFen: Number(f.reviewFen),
                        windowHours: Number(f.windowHours),
                      },
                      "已保存草稿，请另一位运营复核",
                    );
                  }}
                >
                  <label>
                    条款来源
                    <input name="source" defaultValue={item.source} required />
                  </label>
                  <div className="fields">
                    <label>
                      时限（小时）
                      <input
                        name="windowHours"
                        type="number"
                        defaultValue={item.windowHours}
                        required
                      />
                    </label>
                    <label>
                      复核金额（分）
                      <input
                        name="reviewFen"
                        type="number"
                        defaultValue={item.reviewFen}
                        required
                      />
                    </label>
                  </div>
                  <label>
                    政策 Markdown
                    <textarea
                      name="markdown"
                      rows={12}
                      defaultValue={item.markdown}
                      required
                    />
                  </label>
                  <button disabled={busy}>
                    {item.status === "ARCHIVED"
                      ? "从历史版本创建回滚草稿"
                      : "另存为新草稿"}
                  </button>
                </form>
              </div>
            )}
            {item && view === "cases" && (
              <div className="box stack">
                <h3>
                  {item.ticketId} · v{item.revision}
                </h3>
                <p>{item.body}</p>
                {item.reviewState === "DRAFT" && me.role === "OPS" && (
                  <div className="actions">
                    {["APPROVED", "REJECTED"].map((v) => (
                      <button
                        key={v}
                        onClick={() =>
                          write(
                            "case-notes/" + item.id + "/review",
                            { verdict: v },
                            "复核完成",
                          )
                        }
                      >
                        {v === "APPROVED" ? "通过" : "拒绝"}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
            {item?.report && view === "evals" && (
              <div className="box stack">
                {item.report.sample && (
                  <p className="note">
                    历史实验示例。只含汇总数据，未在本机触发推理。
                  </p>
                )}
                {item.report.retested && (
                  <p className="note">
                    原评测的客服并发领取场景使用了错误的数据库。此汇总对四组统一采用
                    C73 全部三次复测，原始批次单独保留。
                  </p>
                )}
                <label>
                  <h3>{groupName(item.report.name)}</h3>
                  <small>{item.report.name}</small>
                  对照实验
                  <select
                    value={compare}
                    onChange={(e) => setCompare(+e.target.value)}
                  >
                    {rows.map((x, i) => (
                      <option key={x.id} value={i}>
                        {groupName(x.report.name)} · {date(x.createdAt, true)}
                      </option>
                    ))}
                  </select>
                </label>
                <table>
                  <thead>
                    <tr>
                      <th>指标</th>
                      <th>当前</th>
                      <th>对照</th>
                    </tr>
                  </thead>
                  <tbody>
                    {Object.entries(item.report)
                      .filter(([k]) => k !== "name")
                      .map(([key, v]) => (
                        <tr key={key}>
                          <td>{metrics[key] || key}</td>
                          <td>{metricValue(key, v)}</td>
                          <td>
                            {metricValue(key, rows[compare]?.report[key])}
                          </td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
