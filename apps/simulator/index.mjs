import { createServer } from "node:http";
import { createHmac, randomUUID } from "node:crypto";
import pg from "pg";
const {
  SIM_DATABASE_URL,
  SIM_PORT,
  APP_ENV,
  API_INTERNAL_URL,
  CALLBACK_SECRET,
  EVAL_SECRET,
} = process.env;
const test = ["test", "eval"].includes(APP_ENV);
if (!CALLBACK_SECRET || !SIM_DATABASE_URL || (test && !EVAL_SECRET))
  throw Error("缺少模拟器配置");
const lanes = APP_ENV === "eval" ? Number(process.env.EVAL_LANES || 1) : 1;
const pools = [],
  settings = [];
if (!Number.isInteger(lanes) || lanes < 1 || lanes > 16)
  throw Error("评测并发数无效");
for (let lane = 0; lane < lanes; lane++) {
  const pool = new pg.Pool({
    connectionString: SIM_DATABASE_URL + (lane ? "_eval_" + lane : ""),
    max: lanes > 1 ? 2 : 8,
  });
  pools.push(pool);
  settings.push({});
  await pool.query(
    "create table if not exists ledger(op_key text primary key, payload jsonb, receipt jsonb, created_at timestamptz default now())",
  );
  await pool.query(
    "create table if not exists instance(name text primary key)",
  );
  await pool.query(
    "insert into instance(name) select $1::text where not exists(select from instance)",
    [APP_ENV],
  );
  if ((await pool.query("select name from instance")).rows[0].name !== APP_ENV)
    throw Error("环境不匹配");
}
const callback = async (lane, data) => {
  const body = JSON.stringify(data),
    time = Date.now().toString();
  const signature = createHmac("sha256", CALLBACK_SECRET)
    .update(time + "." + body)
    .digest("hex");
  const res = await fetch(API_INTERNAL_URL + "/internal/callbacks/simulator", {
    method: "POST",
    body,
    headers: {
      "content-type": "application/json",
      ...(lane
        ? { "X-Eval-Lane": String(lane), "X-Eval-Link": process.env.EVAL_LINK }
        : {}),
      "x-time": time,
      "x-signature": signature,
    },
    signal: AbortSignal.timeout(4000),
  });
  if (!res.ok) throw Error("callback " + res.status);
};
const server = createServer(async (req, res) => {
  const send = (code, data) => {
    res.writeHead(code, { "Content-Type": "application/json" });
    res.end(JSON.stringify(data));
  };
  try {
    const path = req.url;
    if (path === "/health") return send(200, { ok: true });
    const lane = Number(req.headers["x-eval-lane"] || 0);
    if (
      !pools[lane] ||
      (lane &&
        (!process.env.EVAL_LINK ||
          req.headers["x-eval-link"] !== process.env.EVAL_LINK))
    )
      return send(403, {});
    const pool = pools[lane],
      faults = settings[lane],
      sendCallback = (data) => callback(lane, data);
    let raw = "";
    for await (const buf of req) {
      raw += buf;
      if (raw.length > 16000) return send(413, {});
    }
    const b = JSON.parse(raw || "{}");
    if (
      test &&
      path.startsWith("/test/") &&
      req.headers.authorization === "Bearer " + EVAL_SECRET
    ) {
      if (path === "/test/reset") {
        await pool.query("truncate ledger");
        settings[lane] = {};
      }
      if (path === "/test/faults") Object.assign(faults, b);
      if (path === "/test/callback") await sendCallback(b);
      return send(200, {
        ledger: (await pool.query("select * from ledger order by created_at"))
          .rows,
      });
    }
    if (req.headers.authorization !== "Bearer " + CALLBACK_SECRET)
      return send(403, {});
    if (req.method === "GET" && path.startsWith("/operations/")) {
      const key = decodeURIComponent(path.slice(12));
      if (faults.unknown && key.includes("-REFUND-")) return send(503, {});
      const receipt = (
        await pool.query("select receipt from ledger where op_key=$1", [key])
      ).rows[0]?.receipt;
      return receipt ? send(200, receipt) : send(404, {});
    }
    if (
      req.method !== "POST" ||
      path !== "/operations" ||
      !["RECEIVE", "INSPECT", "REFUND", "SHIP", "SIGNED"].includes(b.kind) ||
      !b.opKey
    )
      return send(400, {});
    const data = {
      ...b,
      eventId: randomUUID(),
      time: new Date().toISOString(),
      receipt: "V" + randomUUID().slice(0, 12),
      success: true,
    };
    if (b.kind === "SHIP") data.trackingNo = "SF" + Date.now();
    if (b.kind === "INSPECT" && faults.mismatch) data.qty++;
    if (b.kind === "REFUND" && faults.badAmount) data.amountFen++;
    const saved = (
      await pool.query(
        "insert into ledger(op_key,payload,receipt) values($1,$2,$3) on conflict(op_key) do update set op_key=excluded.op_key where ledger.payload=excluded.payload returning receipt",
        [b.opKey, b, data],
      )
    ).rows[0]?.receipt;
    if (!saved) return send(409, {});
    if (
      b.kind === "REFUND" &&
      (faults.timeout || faults.unknown || (!test && b.amountFen === 59900))
    ) {
      req.socket.destroy();
      return;
    }
    if (b.kind === "SHIP" && faults.earlySign) {
      const early = {
        ...saved,
        kind: "SIGNED",
        opKey: b.ticketId + "-SIGNED-1",
        eventId: randomUUID(),
      };
      await sendCallback(early);
      await sendCallback(early);
    }
    if (!faults.noCallback) {
      await sendCallback(saved);
      if (faults.duplicate) await sendCallback(saved);
    }
    return send(200, saved);
  } catch {
    send(503, { error: "unavailable" });
  }
});
server.listen(Number(SIM_PORT), process.env.BIND_ADDRESS || "127.0.0.1", () =>
  console.log("Simulator ready", SIM_PORT),
);
