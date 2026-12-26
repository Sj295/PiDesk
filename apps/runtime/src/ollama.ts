import {
  getCurrentSystemPrompt,
  type TranscriptContext,
  type AssistantMessage,
} from "@earendil-works/pi-ai";
import type { Choice } from "./tool-options";
import { randomUUID } from "node:crypto";

const url = "http://127.0.0.1:11435/api";
export const qwen = "qwen3:4b";
const digest =
  "359d7dd4bcdab3d86b87d73ac27966f4dbb9f5efdfcc75d34a8764a09474fae7";
export async function verifyOllama() {
  const res = await fetch(url + "/tags", { signal: AbortSignal.timeout(4000) });
  const body = await res.json();
  if (!body.models?.some((m: any) => m.name === qwen && m.digest === digest))
    throw Error("QWEN_MODEL_MISMATCH");
}
// Ollama's unconstrained tool output may contain multiple copies of one call.
// Ask the local model for a single typed JSON call, then pass it through Pi's normal validation and execution.
export async function inferLocal(
  ctx: TranscriptContext,
  tools: Choice[],
  signal?: AbortSignal,
): Promise<AssistantMessage> {
  const declarations = tools.map((t) => {
    const params = t.parameters as any;
    return (
      t.name +
      "(" +
      Object.keys(params.properties)
        .map(
          (k) =>
            k +
            (params.properties[k].enum
              ? "=" + params.properties[k].enum.join("|")
              : ""),
        )
        .join(",") +
      ") " +
      t.description
    );
  });
  const history = ctx.messages
    .filter((m) => m.role !== "system")
    .map((m) => {
      if (m.role === "assistant")
        return {
          role: "assistant",
          content: JSON.stringify(
            m.content
              .filter((x) => x.type === "toolCall")
              .map((x) => ({ name: x.name, args: x.arguments }))[0] || {},
          ),
        };
      const data =
        typeof m.content === "string"
          ? m.content
          : m.content.map((x) => (x.type === "text" ? x.text : "")).join("");
      return {
        role: "user",
        content:
          m.role === "toolResult"
            ? "工具 " + m.toolName + (m.isError ? " 失败 " : " 返回 ") + data
            : data,
      };
    });
  const variants = tools.map((t) => ({
    type: "object",
    properties: {
      name: { type: "string", enum: [t.name] },
      args: t.parameters,
    },
    required: ["name", "args"],
    additionalProperties: false,
  }));
  const format = variants.length === 1 ? variants[0] : { oneOf: variants };
  const start = Date.now();
  const res = await fetch(url + "/chat", {
    method: "POST",
    signal,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model: qwen,
      stream: false,
      think: false,
      keep_alive: "10m",
      format,
      options: { num_ctx: 8192, num_predict: 320, seed: 42, temperature: 0 },
      messages: [
        {
          role: "system",
          content:
            getCurrentSystemPrompt(ctx.messages) +
            "\n只输出下一次工具调用 JSON {name, args}。每轮可用工具见最后一条提示。不要捏造数据。\n",
        },
        ...history,
        {
          role: "user",
          content: "本轮只能选择一个调用。" + declarations.join("\n"),
        },
      ],
    }),
  });
  if (!res.ok) throw Error("OLLAMA_UNAVAILABLE");
  const body = await res.json();
  const input = body.prompt_eval_count,
    output = body.eval_count;
  const msg: AssistantMessage = {
    role: "assistant",
    api: "openai-completions",
    provider: "ollama",
    model: qwen,
    stopReason: "toolUse",
    content: [],
    timestamp: start,
    usage: {
      input,
      output,
      totalTokens: input + output,
      cacheRead: 0,
      cacheWrite: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
  };
  try {
    const call = JSON.parse(body.message.content);
    if (!call.name || !call.args) throw Error("FORMAT");
    msg.content.push({
      type: "toolCall",
      id: randomUUID(),
      name: call.name,
      arguments: call.args,
    });
  } catch {
    msg.stopReason = "error";
    msg.errorMessage = "OLLAMA_FORMAT";
  }
  return msg;
}
