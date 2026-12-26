import { useState, useEffect, useRef } from "react";
import { createRoot } from "react-dom/client";
import {
  ArrowUp,
  ArrowUpRight,
  ArrowLeftRight,
  ChevronDown,
  ChevronRight,
  ChevronsUpDown,
  Check,
  ClipboardList,
  Headphones,
  Inbox,
  LogOut,
  Menu,
  MessageCircle,
  MessageSquare,
  Package,
  PanelLeft,
  PanelRight,
  Plus,
  RefreshCw,
  RotateCcw,
  Settings2,
  ShieldCheck,
  ShoppingBag,
  Square,
  UserRound,
  X,
  History,
  BookOpen,
  Truck,
  Activity,
  ChartNoAxesColumn,
  NotebookTabs,
} from "lucide-react";
import {
  api,
  roles,
  list,
  price,
  photo,
  date,
  label,
  tools,
  terminal,
  type Row,
  type Session,
  type Proposal,
  HttpError,
} from "./api";
import { Badge, Modal, Plan, Ticket } from "./common";
import Staff from "./staff";
import "./style.css";

const titles: Record<string, string> = {
  chat: "售后助手",
  tickets: "我的售后",
  queue: "客服工作台",
  review: "复核工作台",
  policies: "政策管理",
  traces: "任务轨迹",
  evals: "评测对比",
  cases: "历史案例",
};
const suggestions = [
  {
    icon: ArrowLeftRight,
    title: "申请换货",
    desc: "更换尺码或颜色",
    text: "我想申请换货。",
  },
  {
    icon: RotateCcw,
    title: "退货退款",
    desc: "申请整件或部分退货",
    text: "我要申请退货。",
  },
  { icon: Truck, title: "查询进度", desc: "跟踪售后和退款状态", text: "" },
  {
    icon: BookOpen,
    title: "政策咨询",
    desc: "了解退换货条件",
    text: "退换货有哪些条件？签收后几天内可以申请？",
  },
];
function App() {
  const [me, setMe] = useState<Session>(),
    [ready, setReady] = useState(false),
    [err, setErr] = useState(""),
    [modal, setModal] = useState("");
  const alert = useRef<HTMLDivElement>(null);
  const error = (e: any) => {
    setErr(e.message || "连接中断，请检查服务");
    setTimeout(() => alert.current?.focus(), 0);
  };
  const login = async (userId: string) => {
    try {
      const session = await api("sessions", { userId });
      history.replaceState(null, "", location.pathname);
      setMe(session);
      localStorage.setItem("signed", "1");
      setModal("");
      setErr("");
    } catch (e) {
      error(e);
    }
  };
  useEffect(() => {
    api("sessions/current")
      .then(setMe)
      .catch((e) => {
        if (e.status === 401 && !localStorage.signed) return login("U7");
        if (e.status !== 401) error(e);
      })
      .finally(() => setReady(true));
    const expire = () => {
      setMe(undefined);
      setModal("");
      setErr("会话已过期，请重新登录");
    };
    window.addEventListener("expired", expire);
    return () => window.removeEventListener("expired", expire);
  }, []);
  const chooser = (
    <div className="profiles">
      <div className="muted">本地演示账号 · 仅使用合成订单</div>
      {roles.map(([id, name, role]) => (
        <button key={id} onClick={() => login(id)}>
          <span className="avatar">{name[0]}</span>
          {name} <small>{id}</small>
          <span className="grow" />
          {role}
          {me?.userId === id ? <Check /> : <ChevronRight />}
        </button>
      ))}
      {me && (
        <button
          onClick={async () => {
            await api("sessions/current", {}, undefined, "DELETE");
            setMe(undefined);
            setModal("");
            location.hash = "";
          }}
        >
          <LogOut />
          退出登录
        </button>
      )}
    </div>
  );
  return (
    <>
      {err && (
        <div ref={alert} className="alert" role="alert" tabIndex={-1}>
          {err}
          <button className="icon" onClick={() => setErr("")}>
            <X />
          </button>
        </div>
      )}
      {me ? (
        <Desk
          key={me.userId}
          me={me}
          switchUser={() => setModal("accounts")}
          error={error}
        />
      ) : (
        <main className="login">
          <div>
            <Brand />
            <h2>{ready ? "选择账号" : "正在连接…"}</h2>
            {ready && chooser}
          </div>
        </main>
      )}
      {modal && (
        <Modal title="切换身份" close={() => setModal("")}>
          {chooser}
        </Modal>
      )}
    </>
  );
}
function Brand() {
  return (
    <div className="brand">
      <img src="/brand.svg" alt="" />
      PiDesk
    </div>
  );
}
function Desk({
  me,
  switchUser,
  error,
}: {
  me: Session;
  switchUser: () => void;
  error: (e: any) => void;
}) {
  const user = me.role === "USER";
  const nav: { id: string; icon: any }[] = user
    ? [
        { id: "chat", icon: MessageCircle },
        { id: "tickets", icon: ClipboardList },
      ]
    : me.role === "SERVICE"
      ? [
          { id: "queue", icon: Inbox },
          { id: "cases", icon: NotebookTabs },
        ]
      : me.role === "REVIEW"
        ? [{ id: "review", icon: ShieldCheck }]
        : [
            { id: "policies", icon: BookOpen },
            { id: "traces", icon: Activity },
            { id: "evals", icon: ChartNoAxesColumn },
            { id: "cases", icon: NotebookTabs },
          ];
  const [view, setView] = useState(nav[0].id),
    [rid, setRid] = useState(user ? location.hash.slice(1) : ""),
    [conv, setConv] = useState<Row[]>([]),
    [orders, setOrders] = useState<Row[]>([]),
    [ordersReady, setOrdersReady] = useState(false),
    [tickets, setTickets] = useState<Row[]>([]),
    [policy, setPolicy] = useState<Row>(),
    [run, setRun] = useState<Row>();
  const [modal, setModal] = useState(""),
    [drawer, setDrawer] = useState(""),
    [hidden, setHidden] = useState(false),
    [fold, setFold] = useState(false),
    [draft, setDraft] = useState(""),
    [busy, setBusy] = useState(false),
    [hint, setHint] = useState(""),
    [connected, setConnected] = useState(true),
    [selected, setSelected] = useState<Row>(),
    [edit, setEdit] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null),
    bottom = useRef<HTMLDivElement>(null),
    current = useRef(rid);
  const close = () => setModal("");
  const refresh = async () => {
    if (!user) return;
    const [c, o, t, p] = await Promise.all(
      ["conversations", "orders", "tickets", "policies"].map(list),
    );
    setConv(c);
    setOrders(o);
    setTickets(t);
    setOrdersReady(true);
    setPolicy(p[0]);
  };
  const load = async (id = current.current) => {
    if (!id) return;
    const r = await api("runs/" + id);
    if (current.current === id)
      setRun((old) => (old?.id === id && old.lastSeq > r.lastSeq ? old : r));
  };
  const open = (id = "") => {
    current.current = id;
    setRid(id);
    setRun(undefined);
    setDraft("");
    setHint("");
    setDrawer("");
    setModal("");
    setView("chat");
    setEdit(false);
    history.replaceState(null, "", id ? "#" + id : location.pathname);
    if (id) load(id).catch(error);
    else setTimeout(() => input.current?.focus(), 50);
  };
  useEffect(() => {
    refresh().catch(error);
  }, []);
  useEffect(() => {
    if (
      !selected ||
      modal !== "ticket" ||
      ["CLOSED", "CANCELLED"].includes(selected.state)
    )
      return;
    const ticker = setInterval(
      () =>
        api("tickets/" + selected.id)
          .then(setSelected)
          .catch(error),
      2500,
    );
    return () => clearInterval(ticker);
  }, [modal, selected?.id, selected?.state]);
  useEffect(() => {
    if (!rid) return;
    let live = true,
      events: EventSource | undefined;
    const sync = () => load(rid).catch(error);
    (async () => {
      const snap = await api("runs/" + rid);
      if (!live) return;
      setRun(snap);
      let seq = snap.lastSeq;
      events = new EventSource("/api/v1/runs/" + rid + "/events?after=" + seq);
      events.onopen = () => {
        setConnected(true);
        sync();
      };
      events.onerror = () => setConnected(false);
      for (const name of [
        "run.queued",
        "run.started",
        "tool.finished",
        "input.required",
        "proposal.ready",
        "proposal.invalidated",
        "review.pending",
        "ticket.updated",
        "run.ended",
        "run.updated",
      ])
        events.addEventListener(name, (e) => {
          const id = Number((e as MessageEvent).lastEventId);
          if (id <= seq) return;
          seq = id;
          sync();
          if (!name.startsWith("tool.")) refresh().catch(error);
        });
    })().catch(error);
    const id = setInterval(() => {
      if (!document.hidden) sync();
    }, 8000);
    return () => {
      live = false;
      events?.close();
      clearInterval(id);
    };
  }, [rid]);
  useEffect(() => {
    bottom.current?.scrollIntoView({ block: "end" });
  }, [run?.lastSeq, rid, view]);
  const working = run && ["RUNNING", "QUEUED"].includes(run.state);
  const act = async (path: string, body: Row) => {
    if (busy) return;
    setBusy(true);
    setHint("");
    const key = crypto.randomUUID();
    try {
      let result;
      try {
        result = await api(path, body, key);
      } catch (e) {
        if (e instanceof HttpError && e.status < 500) throw e;
        setHint("正在核对提交结果…");
        await load();
        result = await api(path, body, key);
      }
      if (path === "runs") open(result.runId);
      else await load();
      if (path.endsWith("/messages") || path === "runs") {
        setDraft("");
        setEdit(false);
      }
      if (path.startsWith("tickets/") && selected) setSelected(result);
      if (result.outcome === "REPLAN")
        setHint(
          result.reason === "OUT_OF_STOCK"
            ? "目标商品库存不足，尚未创建换货单。"
            : "原方案已失效，请核对最新进度。",
        );
      else setHint("");
      await refresh();
    } catch (e) {
      await load().catch(() => {});
      error(e);
    } finally {
      setBusy(false);
    }
  };
  const send = (text = draft, ticketId?: string) => {
    if (!text.trim() || busy) return;
    setDrawer("");
    setModal("");
    if (!ticketId && run && !terminal(run.state))
      act("runs/" + rid + "/messages", {
        text,
        expectedIntentRev: run.intentRev,
      });
    else act("runs", { text, ...(ticketId ? { ticketId } : {}) });
  };
  const choose = (text: string) => {
    setDrawer("");
    setModal("");
    setView("chat");
    setDraft(text);
    setTimeout(() => input.current?.focus(), 50);
  };
  const consult = (id: string) => send("查询售后单 " + id + " 的进度", id);
  const showTicket = (t: Row) => {
    api("tickets/" + t.id)
      .then((x) => {
        setSelected(x);
        setModal("ticket");
      })
      .catch(error);
  };
  const decision = (p: Proposal, approve: boolean) => {
    const reason = approve ? "" : prompt("请填写拒绝原因", "暂不办理");
    if (!approve && !reason?.trim()) return;
    act("proposals/" + p.id + "/decisions", {
      revision: p.revision,
      stage: "USER",
      verdict: approve ? "APPROVE" : "REJECT",
      reason,
    });
  };
  const orderList = orders.map((o) => (
    <section key={o.lineId} className="order">
      <div className="line">
        <span className="orderNum">订单 {o.orderId}</span>
        <small className="signed">{o.signedAt ? "已签收" : "未签收"}</small>
      </div>
      <div className="goods">
        <img src={photo(o.sku)} alt={o.product} />
        <div>
          <b>{o.product}</b>
          <p>
            {o.color} · {o.size} 码 · {o.bought} 件
          </p>
          <strong>{price(o.paidFen * o.bought)}</strong>
        </div>
      </div>
      <div className="line orderFoot">
        <small>{o.signedAt ? date(o.signedAt) + " 签收" : "等待签收"}</small>
        <button
          onClick={() => choose("订单 " + o.orderId + " 的" + o.product + "，")}
        >
          咨询此单 <ArrowUpRight size={14} />
        </button>
      </div>
    </section>
  ));
  const policyItems = (policy?.markdown || "")
    .split(/^# /m)
    .filter(Boolean)
    .map((text: string, i: number) => {
      const [title, ...body] = text.split("\n");
      return (
        <details key={i} open={modal === "policy" || undefined}>
          <summary>
            <span>{title.slice(5)}</span>
            <small>{title.slice(0, 4)}</small>
            <ChevronDown size={15} />
          </summary>
          <p>{body.join(" ")}</p>
        </details>
      );
    });
  const rail = (
    <>
      <div className="line railHeader">
        <h3>
          <ShoppingBag /> 我的订单
        </h3>
        <button
          className="icon"
          title="刷新订单"
          onClick={() => refresh().catch(error)}
        >
          <RefreshCw size={16} />
        </button>
      </div>
      {orderList}
      <div className="line ruleHead">
        <h3>
          <ShieldCheck /> 售后政策
        </h3>
        <button className="text" onClick={() => setModal("policy")}>
          全部 <ChevronRight size={14} />
        </button>
      </div>
      {policyItems}
      <p className="footnote">
        v{policy?.revision} ·{" "}
        {policy &&
          new Date(policy.startsAt).toLocaleDateString("zh-CN", {
            timeZone: "Asia/Shanghai",
          })}{" "}
        生效
      </p>
    </>
  );
  const navPane = (
    <>
      <div className="brandRow">
        <Brand />
        <button
          className="icon deskOnly"
          title="收起菜单"
          onClick={() => setFold(true)}
        >
          <PanelLeft size={17} />
        </button>
      </div>
      {user && (
        <button className="primary new" onClick={() => open()}>
          <Plus size={18} /> 新建会话
        </button>
      )}
      <nav>
        {nav.map(({ id, icon: Icon }) => (
          <button
            className={view === id ? "active" : ""}
            aria-label={titles[id]}
            aria-current={view === id ? "page" : undefined}
            aria-description={
              id === "tickets" ? `共 ${tickets.length} 个售后单` : undefined
            }
            key={id}
            onClick={() => {
              setView(id);
              setDrawer("");
              refresh().catch(error);
            }}
          >
            <Icon />
            {titles[id]}
            {id === "tickets" && tickets.length > 0 && (
              <small>{tickets.length}</small>
            )}
          </button>
        ))}
      </nav>
      {user && (
        <div className="recents">
          <div className="historyTitle">最近会话</div>
          {conv.length === 0 ? (
            <div className="noHistory">
              <History size={17} />
              暂无会话记录
            </div>
          ) : (
            conv.map((x) => (
              <button
                key={x.id}
                onClick={() => open(x.runId)}
                className={"history " + (x.runId === rid ? "current" : "")}
              >
                <MessageSquare size={15} />
                <span>{x.title}</span>
              </button>
            ))
          )}
        </div>
      )}
      <div className="grow" />
      {user && (
        <button className="setting" onClick={() => setModal("prefs")}>
          <Settings2 />
          偏好设置
        </button>
      )}
      <button onClick={switchUser} className="profile" aria-label="切换身份">
        <span className="avatar">{me.name[0]}</span>
        <span>
          <b>{me.name}</b>
          <small>
            {roles.find((x) => x[0] === me.userId)?.[2]} · {me.userId}
          </small>
        </span>
        <span className="grow" />
        <ChevronsUpDown />
      </button>
    </>
  );
  const suggest = (index: number, text: string) => {
    const eligible = orders.filter((o) => o.signedAt && o.available > 0);
    if (index === 2) {
      if (tickets.length) setView("tickets");
      else choose("我想查询售后进度");
      return;
    }
    if (index === 0 || index === 1) {
      const item =
        index === 0
          ? eligible.find((o) => o.size === "M") || eligible[0]
          : eligible.find((o) => o.product.includes("夹克")) || eligible[0];
      if (!item) {
        choose("请先查询我的订单，看看哪些商品还能办理售后。");
        return;
      }
      const itemInfo = "订单 " + item.orderId + " 的" + item.product;
      if (index === 1) {
        choose(itemInfo + "，我要退货一件。");
        return;
      }
      choose(
        itemInfo +
          "，只换一件 " +
          (item.size === "M" ? "L" : "M") +
          " 码。保持原色，缺货先告诉我其他颜色。",
      );
      return;
    }
    choose(text);
  };
  const welcome = (
    <section className="welcome">
      <div className="hero">
        <img src="/assistant.webp" alt="PiDesk 助手" />
        <h1>你好，{me.name}！</h1>
        <p>我是 PiDesk 售后助手，今天有什么可以帮你？</p>
      </div>
      <div className="suggestions">
        {suggestions.map(({ icon: Icon, title, desc, text }, i) => (
          <button
            key={title}
            disabled={i < 3 && !ordersReady}
            onClick={() => suggest(i, text)}
          >
            <span className={"tile color" + i}>
              <Icon />
            </span>
            <span>
              <b>{title}</b>
              <small>{desc}</small>
            </span>
            <ArrowUpRight size={16} />
          </button>
        ))}
      </div>
    </section>
  );
  const ticketView = (t: Row) => (
    <Ticket
      t={t}
      busy={busy}
      refresh={() => (modal ? showTicket(t) : load().catch(error))}
      consult={consult}
      action={(op, b) =>
        act("tickets/" + t.id + "/" + op, { ...b, expectedVersion: t.version })
      }
    />
  );
  const dialogue = run && (
    <div className="dialogue">
      {run.messages.map((msg: Row) => (
        <div className={"msg " + msg.sender} key={msg.seq}>
          {msg.sender !== "USER" && (
            <div className="mini">
              {msg.sender === "AGENT" ? (
                <img src="/assistant.webp" alt="" />
              ) : (
                <Headphones />
              )}
            </div>
          )}
          <div>
            <small>
              {msg.sender === "USER"
                ? "我"
                : msg.sender === "SERVICE"
                  ? "人工客服"
                  : "PiDesk 助手"}
              　{date(msg.createdAt, true)}
            </small>
            <div className="bubble">{msg.content}</div>
          </div>
        </div>
      ))}
      <details className="events">
        <summary>
          <Activity size={15} /> 处理记录 <ChevronDown size={14} />
        </summary>
        {run.events.map((e: Row) => (
          <div key={e.seq}>
            {date(e.createdAt, true)}　
            {tools[e.data.name] ||
              label[e.data.state] ||
              ({ "proposal.invalidated": "原方案已失效" } as Row)[e.type] ||
              "已提交需求"}
          </div>
        ))}
      </details>
      {working && (
        <div className="thinking">
          <span />
          {tools[run.events.at(-1)?.data.name] || "正在核对你的需求"}…
        </div>
      )}
      {run.proposals.map((p: Row) =>
        p.status === "ACCEPTED" ? null : (
          <Plan key={p.id} p={p}>
            {p.status === "WAIT_CONFIRM" && (
              <div className="actions">
                <button
                  className="primary"
                  disabled={busy}
                  onClick={() => decision(p as Proposal, true)}
                >
                  {busy ? "正在核对…" : "确认方案"}
                </button>
                <button
                  disabled={busy}
                  onClick={() => {
                    setEdit(true);
                    input.current?.focus();
                  }}
                >
                  修改需求
                </button>
                <button
                  disabled={busy}
                  onClick={() => decision(p as Proposal, false)}
                >
                  拒绝
                </button>
              </div>
            )}
          </Plan>
        ),
      )}
      {run.ticket && ticketView(run.ticket)}
      <div ref={bottom} />
    </div>
  );
  const right = user && view === "chat" && !hidden;
  return (
    <div
      className={"shell " + (right ? "withRail " : "") + (fold ? "fold" : "")}
    >
      {drawer && (
        <button
          aria-label="关闭抽屉"
          className="shade"
          onClick={() => setDrawer("")}
        />
      )}
      <aside className={"side " + (drawer === "left" ? "show" : "")}>
        {navPane}
      </aside>
      <main>
        <header>
          <div className="flex">
            <button
              className="icon mobile"
              aria-label="菜单"
              onClick={() => setDrawer("left")}
            >
              <Menu />
            </button>
            {fold && (
              <button
                className="icon deskOnly"
                aria-label="展开菜单"
                onClick={() => setFold(false)}
              >
                <PanelLeft />
              </button>
            )}
            <h2>{titles[view]}</h2>
            {view === "chat" && (
              <span className={"online " + (!connected ? "offline" : "")}>
                <i />
                {connected ? "在线" : "重连中"}
              </span>
            )}
          </div>
          <div className="flex actions-head">
            {view === "chat" && (
              <>
                <button
                  className="icon"
                  title="转人工客服"
                  onClick={() => send("我需要转人工客服")}
                >
                  <Headphones size={17} />
                  <span>人工客服</span>
                </button>
                <button
                  title="订单与政策"
                  className="icon"
                  onClick={() => {
                    if (innerWidth <= 1080) setDrawer("right");
                    else setHidden(!hidden);
                  }}
                >
                  <PanelRight size={18} />
                </button>
              </>
            )}
            {!user && (
              <button onClick={switchUser} className="ghost">
                <UserRound />
                切换身份
              </button>
            )}
          </div>
        </header>
        {view === "chat" ? (
          <>
            <div className={"scroll " + (!rid ? "landing" : "")}>
              {!rid
                ? welcome
                : dialogue || <p className="empty">正在加载会话…</p>}
            </div>
            <div className="composeWrap">
              {run && (
                <div className="line progress">
                  <Badge state={run.state} />
                  {!terminal(run.state) && (
                    <button
                      className="text"
                      disabled={busy}
                      onClick={() =>
                        act("runs/" + rid + "/cancel", {
                          expectedVersion: run.version,
                          reason: "用户停止",
                        })
                      }
                    >
                      <Square size={13} /> 停止任务
                    </button>
                  )}
                </div>
              )}
              {hint && (
                <div className="note" role="status">
                  {hint}
                </div>
              )}
              <div className="composer">
                <textarea
                  aria-label="售后需求"
                  ref={input}
                  placeholder={
                    edit
                      ? "请描述要修改的内容…"
                      : working
                        ? "可以继续补充或修改需求…"
                        : "描述你的售后需求，例如「想把黑色 T 恤换成 L 码」"
                  }
                  value={draft}
                  rows={2}
                  maxLength={1500}
                  onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (
                      e.key === "Enter" &&
                      !e.shiftKey &&
                      !e.nativeEvent.isComposing
                    ) {
                      e.preventDefault();
                      send();
                    }
                  }}
                />
                <div className="line">
                  <button className="ghost" onClick={() => setModal("orders")}>
                    <Package size={16} /> 关联订单
                  </button>
                  <div className="flex">
                    <small className="enter">Enter 发送</small>
                    <button
                      className="primary send"
                      aria-label="发送"
                      disabled={busy || !draft.trim()}
                      onClick={() => send()}
                    >
                      <ArrowUp size={21} />
                    </button>
                  </div>
                </div>
              </div>
              <p className="caption">
                <ShieldCheck size={13} /> AI
                生成的内容仅供参考，退换货将在你确认后办理
              </p>
            </div>
          </>
        ) : view === "tickets" ? (
          <div className="content">
            <div className="line">
              <h3>售后记录 · {tickets.length}</h3>
              <button
                className="icon"
                title="刷新"
                onClick={() => refresh().catch(error)}
              >
                <RefreshCw />
              </button>
            </div>
            {tickets.length === 0 && (
              <div className="empty">
                <Inbox />
                暂无售后单
                <button className="text" onClick={() => open()}>
                  咨询售后助手
                </button>
              </div>
            )}
            {tickets.map((t) => (
              <button
                key={t.id}
                className="entry"
                onClick={() => showTicket(t)}
              >
                <img src={photo(t.snapshot.originalSku)} alt="" />
                <span>
                  <b>
                    {t.snapshot.product} × {t.qty}
                  </b>
                  <small>
                    {t.id} · {t.action === "RETURN" ? "退货" : "换货"} ·{" "}
                    {date(t.createdAt)}
                  </small>
                </span>
                <div className="grow" />
                <Badge state={t.state} />
                <ChevronRight />
              </button>
            ))}
          </div>
        ) : (
          <Staff key={view} view={view} me={me} error={error} />
        )}
      </main>
      {user && view === "chat" && (
        <aside className={"rail " + (drawer === "right" ? "show" : "")}>
          {rail}
        </aside>
      )}
      {modal && (
        <Modal
          title={
            (
              {
                orders: "关联订单",
                prefs: "偏好设置",
                ticket: "售后详情",
                policy: "售后政策",
              } as Row
            )[modal]
          }
          close={close}
        >
          {modal === "orders" ? (
            orderList
          ) : modal === "policy" ? (
            <>
              <p>
                {policy?.source} · v{policy?.revision}
              </p>
              {policyItems}
            </>
          ) : modal === "prefs" ? (
            <Preferences error={error} me={me} />
          ) : (
            selected && ticketView(selected)
          )}
        </Modal>
      )}
    </div>
  );
}
function Preferences({ me, error }: { me: Session; error: (e: any) => void }) {
  const [items, setItems] = useState<Row[]>([]);
  const sync = () => list("preferences").then(setItems).catch(error);
  useEffect(() => {
    sync();
  }, []);
  return (
    <>
      <p className="muted">
        仅在你主动保存后，助手才会在 90 天内参考这些偏好。每次办理仍需本人确认。
      </p>
      {["size", "color"].map((k) => {
        const v = items.find((i) => i.key === k);
        return (
          <form
            key={k + (v?.value || "")}
            className="pref"
            onSubmit={(e) => {
              e.preventDefault();
              api(
                "preferences/" + k,
                { value: new FormData(e.currentTarget).get(k), consent: true },
                undefined,
                "PUT",
              )
                .then(sync)
                .catch(error);
            }}
          >
            <label>
              {k === "size" ? "常用尺码" : "偏好颜色"}
              <input name={k} required defaultValue={v?.value} maxLength={18} />
            </label>
            <button>同意并保存</button>
            {v && (
              <button
                type="button"
                onClick={() =>
                  api("preferences/" + k, {}, undefined, "DELETE")
                    .then(sync)
                    .catch(error)
                }
              >
                删除
              </button>
            )}
          </form>
        );
      })}
      <small>
        当前环境 · {me.env}　{me.mode === "fixture" ? "本地模型桩" : me.model}
      </small>
    </>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
