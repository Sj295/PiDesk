import { appendFileSync, existsSync, readFileSync } from "node:fs";
import type { Usage } from "@earendil-works/pi-ai";
import { randomUUID } from "node:crypto";

// All evaluation lanes share one Node process. Reserve synchronously before
// starting I/O and account for failed calls with missing usage conservatively.
export type Rates = { input: number; output: number; cache: number };
export const rates = {
  input: Number(process.env.INPUT_CNY_PER_M || 2),
  output: Number(process.env.OUTPUT_CNY_PER_M || 8),
  cache: Number(process.env.CACHE_CNY_PER_M || 0.04),
};
export function charge(
  usage: Pick<Usage, "input" | "output" | "cacheRead" | "cacheWrite">,
  r: Rates = rates,
) {
  return (
    (r.input * (usage.input + usage.cacheWrite) +
      r.output * usage.output +
      r.cache * usage.cacheRead) /
    1e6
  );
}
export class Meter {
  spent = 0;
  readonly reserved: number;
  constructor(
    private cap: number,
    private path: string,
    private prices: Rates,
  ) {
    if (
      !Number.isFinite(cap) ||
      cap <= 0 ||
      !path ||
      Object.values(prices).some((v) => !Number.isFinite(v) || v <= 0)
    )
      throw Error("EVAL_BUDGET_CONFIG");
    this.reserved =
      (32000 * Math.max(prices.input, prices.cache) + 1200 * prices.output) /
      1e6;
    if (existsSync(path))
      for (const line of readFileSync(path, "utf8")
        .trim()
        .split("\n")
        .filter(Boolean))
        this.spent += JSON.parse(line).delta;
  }
  reserve(runId: string, model: string) {
    if (this.spent + this.reserved > this.cap) throw Error("COST_LIMIT");
    const id = randomUUID();
    const write = (delta: number, result: Record<string, unknown>) => {
      appendFileSync(
        this.path,
        JSON.stringify({ id, runId, model, delta, ...result }) + "\n",
        { mode: 0o600 },
      );
      this.spent += delta;
    };
    write(this.reserved, { stage: "reserve" });
    let settled = false;
    return (u: Usage) => {
      if (settled) throw Error("DUPLICATE_SETTLEMENT");
      settled = true;
      const known =
        u.totalTokens > 0 && u.input + u.cacheRead + u.cacheWrite > 0;
      const cost = known ? charge(u, this.prices) : this.reserved;
      write(cost - this.reserved, {
        stage: "result",
        known,
        cost,
        input: u.input + u.cacheWrite,
        output: u.output,
        cache: u.cacheRead,
      });
    };
  }
}
export const meter =
  process.env.APP_ENV === "eval" && process.env.MODEL_MODE === "live"
    ? new Meter(
        Number(process.env.EVAL_COST_LIMIT),
        process.env.EVAL_LEDGER!,
        rates,
      )
    : undefined;
