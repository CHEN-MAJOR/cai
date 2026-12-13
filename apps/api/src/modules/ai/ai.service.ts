import { randomUUID } from "node:crypto";
import { ProxyAgent } from "undici";
import { env } from "../../config/env.js";
import type { AiModelConfig } from "./providers.js";

export type AiRole = "system" | "user" | "assistant" | "tool";

export interface AiToolCall {
  id: string;
  type: "function";
  function: {
    name: string;
    arguments: string;
  };
}

export interface AiToolDefinition {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

export interface AiTextContentPart {
  type: "text";
  text: string;
}

export interface AiImageContentPart {
  type: "image_url";
  image_url: {
    url: string;
  };
}

export type AiMessageContent = string | Array<AiTextContentPart | AiImageContentPart> | null;

export interface AiChatMessage {
  role: AiRole;
  content: AiMessageContent;
  tool_calls?: AiToolCall[];
  tool_call_id?: string;
}

export interface AiUsage {
  promptTokens: number | null;
  completionTokens: number | null;
  totalTokens: number | null;
}

export interface AiStreamOptions {
  temperature?: number;
  maxTokens?: number;
  tools?: AiToolDefinition[];
  /** 稳定会话 ID，用于 OpenCode Go 等要求 x-opencode-session 的网关。 */
  sessionId?: string;
}

export type AiStreamChunk =
  | { type: "content"; delta: string }
  | { type: "reasoning"; delta: string }
  | { type: "usage"; usage: AiUsage }
  | { type: "tool_calls"; calls: AiToolCall[] };

export interface AiConnectionTestResult {
  ok: boolean;
  latencyMs: number;
  message: string;
}

let proxyDispatcher: ProxyAgent | undefined;

export async function* streamAiResponse(
  messages: AiChatMessage[],
  modelConfig: AiModelConfig,
  options: AiStreamOptions = {},
  signal?: AbortSignal
): AsyncGenerator<AiStreamChunk> {
  if (modelConfig.kind === "mock") {
    yield* streamMockResponse(messages, signal);
    return;
  }

  yield* streamOpenAiCompatibleResponse(messages, modelConfig, options, signal);
}

export async function testAiConnection(
  modelConfig: AiModelConfig
): Promise<AiConnectionTestResult> {
  if (modelConfig.kind === "mock") {
    return { ok: true, latencyMs: 0, message: "本地模拟模型可用" };
  }

  const startedAt = Date.now();

  try {
    const response = await fetch(
      `${trimTrailingSlash(modelConfig.baseUrl)}/chat/completions`,
      {
        method: "POST",
        headers: buildAiHeaders(modelConfig, `ses_test_${randomUUID()}`),
        body: JSON.stringify({
          model: modelConfig.model,
          messages: [{ role: "user", content: "ping" }],
          max_tokens: 16,
          stream: false
        }),
        dispatcher: getProxyDispatcher(),
        signal: AbortSignal.timeout(
          Math.min(env.AI_REQUEST_TIMEOUT_MS, 20_000)
        )
      } as RequestInit & { dispatcher?: ProxyAgent }
    );
    const latencyMs = Date.now() - startedAt;

    if (!response.ok) {
      const body = await response.text();
      return {
        ok: false,
        latencyMs,
        message: `${modelConfig.providerLabel} 返回 ${response.status}：${truncate(body, 240)}`
      };
    }

    await response.body?.cancel();
    return {
      ok: true,
      latencyMs,
      message: `${modelConfig.providerLabel} 连接正常`
    };
  } catch (error) {
    return {
      ok: false,
      latencyMs: Date.now() - startedAt,
      message: error instanceof Error ? error.message : "连接失败"
    };
  }
}

async function* streamMockResponse(
  messages: AiChatMessage[],
  signal?: AbortSignal
): AsyncGenerator<AiStreamChunk> {
  const latestUserMessage = aiContentText(
    [...messages].reverse().find((message) => message.role === "user")?.content
  );
  const reasoning =
    "这是本地 mock 模型的思考过程：先理解用户问题，再整理一段清晰、直接的回答。";
  const text = `已收到你的问题：${latestUserMessage}\n\n这是本地 mock 模型返回的流式内容。`;

  for (const chunk of splitChunks(reasoning)) {
    signal?.throwIfAborted();
    await delay(18);
    yield { type: "reasoning", delta: chunk };
  }

  for (const chunk of splitChunks(text)) {
    signal?.throwIfAborted();
    await delay(28);
    yield { type: "content", delta: chunk };
  }

  const promptChars = messages.reduce(
    (total, message) => total + aiContentText(message.content).length,
    0
  );
  const promptTokens = Math.max(1, Math.ceil(promptChars / 4));
  const completionTokens = Math.max(1, Math.ceil(text.length / 4));
  yield {
    type: "usage",
    usage: {
      promptTokens,
      completionTokens,
      totalTokens: promptTokens + completionTokens
    }
  };
}

async function* streamOpenAiCompatibleResponse(
  messages: AiChatMessage[],
  modelConfig: AiModelConfig,
  options: AiStreamOptions,
  signal?: AbortSignal
): AsyncGenerator<AiStreamChunk> {
  const url = `${trimTrailingSlash(modelConfig.baseUrl)}/chat/completions`;
  const request = (includeUsage: boolean) =>
    fetchWithRetry(
      url,
      {
        method: "POST",
        headers: buildAiHeaders(modelConfig, options.sessionId),
        body: JSON.stringify(
          buildRequestBody(messages, modelConfig, options, includeUsage)
        ),
        dispatcher: getProxyDispatcher()
      },
      signal
    );

  let response = await request(true);

  // 部分兼容服务不认识 stream_options，遇到 400/422 时回退到普通流式请求。
  if (!response.ok && (response.status === 400 || response.status === 422)) {
    const errorText = await response.text();
    if (/stream_options|include_usage/i.test(errorText)) {
      response = await request(false);
    } else {
      throw new Error(
        `${modelConfig.providerLabel} 请求失败：${response.status} ${truncate(errorText, 500)}`
      );
    }
  }

  if (!response.ok || !response.body) {
    const message = await response.text();
    throw new Error(
      `${modelConfig.providerLabel} 请求失败：${response.status} ${truncate(message, 500)}`
    );
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let finished = false;
  const toolCalls = new Map<
    number,
    { id: string; name: string; arguments: string }
  >();

  const collectToolCalls = (chunk: ReturnType<typeof readChunk>) => {
    for (const call of chunk.toolCalls ?? []) {
      const current = toolCalls.get(call.index) ?? {
        id: "",
        name: "",
        arguments: ""
      };
      if (call.id) current.id = call.id;
      if (call.name) current.name = call.name;
      if (call.arguments) current.arguments += call.arguments;
      toolCalls.set(call.index, current);
    }
  };

  try {
    outer: while (true) {
      const { done, value } = await reader.read();

      if (done) {
        break;
      }

      buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, "\n");
      const parsed = parseSseBuffer(buffer);
      buffer = parsed.remainder;

      for (const data of parsed.events) {
        if (data === "[DONE]") {
          finished = true;
          break outer;
        }

        const chunk = readChunk(data);
        if (chunk.reasoning) {
          yield { type: "reasoning", delta: chunk.reasoning };
        }
        if (chunk.content) {
          yield { type: "content", delta: chunk.content };
        }
        if (chunk.usage) {
          yield { type: "usage", usage: chunk.usage };
        }
        collectToolCalls(chunk);
      }
    }

    if (!finished) {
      const finalData = buffer.trim();
      if (finalData.startsWith("data:")) {
        const chunk = readChunk(finalData.slice(5).trim());
        if (chunk.reasoning) {
          yield { type: "reasoning", delta: chunk.reasoning };
        }
        if (chunk.content) {
          yield { type: "content", delta: chunk.content };
        }
        if (chunk.usage) {
          yield { type: "usage", usage: chunk.usage };
        }
        collectToolCalls(chunk);
      }
    }

    const calls = [...toolCalls.entries()]
      .sort(([left], [right]) => left - right)
      .map(([index, call]) => ({
        id: call.id || `call_${index}`,
        type: "function" as const,
        function: {
          name: call.name,
          arguments: call.arguments
        }
      }))
      .filter((call) => call.function.name);

    if (calls.length) {
      yield { type: "tool_calls", calls };
    }
  } finally {
    reader.releaseLock();
  }
}

function aiContentText(content: AiMessageContent | undefined) {
  if (typeof content === "string") return content;
  if (!content) return "";
  return content
    .filter((part): part is AiTextContentPart => part.type === "text")
    .map((part) => part.text)
    .join("\n");
}

function buildAiHeaders(modelConfig: AiModelConfig, sessionId?: string) {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Authorization: `Bearer ${modelConfig.apiKey}`
  };

  // OpenCode Console/Go 要求稳定的会话标识，并建议使用客户端自己的 User-Agent。
  if (isOpenCodeGateway(modelConfig.baseUrl)) {
    headers["User-Agent"] = "cai/0.1.0";
    if (sessionId) {
      headers["x-opencode-session"] = sessionId;
    }
  }

  return headers;
}

function isOpenCodeGateway(baseUrl: string) {
  try {
    const hostname = new URL(baseUrl).hostname;
    return hostname === "opencode.ai" || hostname.endsWith(".opencode.ai");
  } catch {
    return false;
  }
}

function buildRequestBody(
  messages: AiChatMessage[],
  modelConfig: AiModelConfig,
  options: AiStreamOptions,
  includeUsage: boolean
) {
  const isReasoningModel = modelConfig.model.includes("reasoner");
  const temperature = options.temperature ?? 0.7;
  const maxTokens =
    options.maxTokens && options.maxTokens > 0
      ? Math.min(Math.round(options.maxTokens), 100_000)
      : undefined;

  return {
    model: modelConfig.model,
    messages,
    stream: true,
    ...(isReasoningModel ? {} : { temperature }),
    ...(maxTokens ? { max_tokens: maxTokens } : {}),
    ...(options.tools?.length && !isReasoningModel
      ? { tools: options.tools, tool_choice: "auto" }
      : {}),
    ...(includeUsage ? { stream_options: { include_usage: true } } : {})
  };
}

function parseSseBuffer(buffer: string) {
  const events: string[] = [];
  let remainder = buffer;
  let boundaryIndex = remainder.indexOf("\n\n");

  while (boundaryIndex !== -1) {
    const rawEvent = remainder.slice(0, boundaryIndex);
    remainder = remainder.slice(boundaryIndex + 2);
    const data = rawEvent
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trim())
      .join("\n");

    if (data) {
      events.push(data);
    }

    boundaryIndex = remainder.indexOf("\n\n");
  }

  return { events, remainder };
}

function readChunk(data: string) {
  try {
    const payload = JSON.parse(data) as {
      choices?: Array<{
        delta?: {
          content?: string | Array<string | { text?: string }>;
          reasoning_content?: string;
          reasoning?: string;
          tool_calls?: Array<{
            index?: number;
            id?: string;
            function?: {
              name?: string;
              arguments?: string;
            };
          }>;
        };
      }>;
      usage?: {
        prompt_tokens?: number;
        completion_tokens?: number;
        total_tokens?: number;
        promptTokens?: number;
        completionTokens?: number;
        totalTokens?: number;
      } | null;
    };
    const delta = payload.choices?.[0]?.delta;
    return {
      content: readContent(delta?.content),
      reasoning: delta?.reasoning_content ?? delta?.reasoning ?? "",
      usage: readUsage(payload.usage),
      toolCalls: (delta?.tool_calls ?? []).map((call) => ({
        index: call.index ?? 0,
        id: call.id,
        name: call.function?.name,
        arguments: call.function?.arguments
      }))
    };
  } catch {
    return { content: "", reasoning: "", usage: undefined, toolCalls: [] };
  }
}

function readContent(
  content: string | Array<string | { text?: string }> | undefined
) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => (typeof part === "string" ? part : part?.text ?? ""))
      .join("");
  }
  return "";
}

function readUsage(
  usage:
    | {
        prompt_tokens?: number;
        completion_tokens?: number;
        total_tokens?: number;
        promptTokens?: number;
        completionTokens?: number;
        totalTokens?: number;
      }
    | null
    | undefined
): AiUsage | undefined {
  if (!usage) return undefined;

  const promptTokens = toTokenNumber(usage.prompt_tokens ?? usage.promptTokens);
  const completionTokens = toTokenNumber(
    usage.completion_tokens ?? usage.completionTokens
  );
  const totalTokens =
    toTokenNumber(usage.total_tokens ?? usage.totalTokens) ??
    (promptTokens != null || completionTokens != null
      ? (promptTokens ?? 0) + (completionTokens ?? 0)
      : null);

  if (promptTokens == null && completionTokens == null && totalTokens == null) {
    return undefined;
  }

  return { promptTokens, completionTokens, totalTokens };
}

function toTokenNumber(value: unknown) {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.max(0, Math.round(value))
    : null;
}

async function fetchWithRetry(
  url: string,
  init: RequestInit & { dispatcher?: ProxyAgent },
  outerSignal?: AbortSignal
) {
  let lastError: unknown;

  for (let attempt = 0; attempt <= env.AI_MAX_RETRIES; attempt += 1) {
    outerSignal?.throwIfAborted();
    const timeoutSignal = AbortSignal.timeout(env.AI_REQUEST_TIMEOUT_MS);
    const signal = outerSignal
      ? AbortSignal.any([outerSignal, timeoutSignal])
      : timeoutSignal;

    try {
      const response = await fetch(url, { ...init, signal });

      if (!isRetryableStatus(response.status) || attempt === env.AI_MAX_RETRIES) {
        return response;
      }

      await response.body?.cancel();
      await delay(retryDelay(attempt));
    } catch (error) {
      lastError = error;

      if (outerSignal?.aborted || attempt === env.AI_MAX_RETRIES) {
        throw error;
      }

      await delay(retryDelay(attempt));
    }
  }

  throw lastError instanceof Error
    ? lastError
    : new Error("AI provider request failed after retries");
}

function isRetryableStatus(status: number) {
  return status === 408 || status === 425 || status === 429 || status >= 500;
}

function retryDelay(attempt: number) {
  return Math.min(500 * 2 ** attempt, 4000);
}

function getProxyDispatcher() {
  const proxyUrl =
    process.env.HTTPS_PROXY ??
    process.env.HTTP_PROXY ??
    process.env.https_proxy ??
    process.env.http_proxy;

  if (!proxyUrl) {
    return undefined;
  }

  proxyDispatcher ??= new ProxyAgent(proxyUrl);
  return proxyDispatcher;
}

function trimTrailingSlash(value: string) {
  return value.replace(/\/+$/, "");
}

function truncate(value: string, maxLength: number) {
  return value.length > maxLength ? `${value.slice(0, maxLength)}...` : value;
}

function splitChunks(value: string) {
  return value.match(/[\s\S]{1,6}/g) ?? [];
}

function delay(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
