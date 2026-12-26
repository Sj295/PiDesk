import { post, run, laneScope } from "./runtime";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { writeFileSync } from "node:fs";
const worker = process.env.WORKER_ID || randomUUID();
if (!process.env.WORKER_SECRET || !process.env.MCP_URL)
  throw Error("缺少内部服务配置");
import { verifyOllama } from "./ollama";
if (process.env.MODEL_MODE === "ollama") await verifyOllama();
if (!["live", "fixture", "ollama"].includes(process.env.MODEL_MODE || ""))
  throw Error("无效的 MODEL_MODE");
if (process.env.MODEL_MODE === "live" && !process.env.DASHSCOPE_API_KEY)
  throw Error("缺少 DASHSCOPE_API_KEY");
let closing = false,
  ready = false;
process.on("SIGTERM", () => (closing = true));
process.on("SIGINT", () => (closing = true));
console.info(
  "PiDesk Worker",
  process.env.APP_ENV,
  process.env.MODEL_MODE,
  process.env.MODEL_PRIMARY,
);
const lanes =
  process.env.APP_ENV === "eval" ? Number(process.env.EVAL_LANES || 1) : 1;
async function poll(lane: number) {
  const active = new Set<Promise<void>>();
  while (!closing) {
    try {
      if (active.size >= Number(process.env.WORKER_CONCURRENCY || 8)) {
        await Promise.race(active);
        continue;
      }
      const claim = await post("claim", { worker });
      if (!ready) {
        if (process.env.READY_FILE)
          writeFileSync(process.env.READY_FILE, "ready");
        ready = true;
        console.info("Worker ready");
      }
      if (!claim) {
        await delay(
          process.env.MODEL_MODE === "fixture" ? 70 : lanes > 1 ? 300 : 200,
        );
        continue;
      }
      const task = run(claim)
        .catch(() => console.warn("任务中断", claim.id))
        .finally(() => active.delete(task));
      active.add(task);
    } catch {
      console.warn("服务暂时不可用，等待重连");
      await delay(2500);
    }
  }
  await Promise.allSettled(active);
}
await Promise.all(
  Array.from({ length: lanes }, (_, i) => laneScope.run(i, () => poll(i))),
);
