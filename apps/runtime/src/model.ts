import { providerTools, type Choice } from "./tool-options";
import { streamSimple } from "@earendil-works/pi-ai/api/openai-completions";
import type {
  Model,
  SimpleStreamOptions,
  TranscriptContext,
} from "@earendil-works/pi-ai";

export const primary = process.env.MODEL_PRIMARY || "deepseek-v4.1-flash-1214";
export const model = (id = primary): Model<"openai-completions"> => ({
  id,
  name: id,
  provider: "dashscope",
  api: "openai-completions",
  baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
  reasoning: false,
  input: ["text"],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 32000,
  maxTokens: 1200,
  compat: {
    supportsStore: false,
    supportsDeveloperRole: false,
    supportsReasoningEffort: false,
    maxTokensField: "max_tokens",
    supportsStrictMode: false,
  },
});
export function live(
  id: string,
  ctx: TranscriptContext,
  opts?: SimpleStreamOptions,
  tools?: Choice[],
) {
  if (!process.env.DASHSCOPE_API_KEY) throw Error("DASHSCOPE_API_KEY 未配置");
  return streamSimple(model(id), ctx, {
    ...opts,
    apiKey: process.env.DASHSCOPE_API_KEY,
    temperature: 0,
    maxTokens: 1200,
    maxRetries: 0,
    onPayload: (p) => ({
      ...(p as object),
      ...(tools ? { tools: providerTools(tools) } : {}),
      enable_thinking: false,
      parallel_tool_calls: false,
      tool_choice: "required",
    }),
  });
}
