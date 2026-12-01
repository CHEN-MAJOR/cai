import { ProxyAgent } from "undici";
import { env } from "../../config/env.js";

export interface EmbeddingConfig {
  provider: "openai-compatible" | "gemini";
  baseUrl: string;
  apiKey: string;
  model: string;
  dimensions: number;
  batchSize: number;
  maxChunks: number;
}

let proxyDispatcher: ProxyAgent | undefined;

export function getEmbeddingConfig(): EmbeddingConfig | null {
  if (env.NODE_ENV === "test") return null;
  if (env.EMBEDDING_PROVIDER === "none") return null;

  if (env.EMBEDDING_PROVIDER === "gemini") {
    const apiKey =
      env.EMBEDDING_API_KEY ??
      env.GEMINI_API_KEY ??
      (env.AI_PROVIDER === "gemini" ? env.AI_API_KEY : undefined);
    if (!apiKey) return null;

    const baseUrl =
      env.EMBEDDING_BASE_URL ??
      env.GEMINI_BASE_URL ??
      (env.AI_PROVIDER === "gemini" ? env.AI_BASE_URL : undefined) ??
      "https://generativelanguage.googleapis.com/v1beta/openai";

    return {
      provider: "gemini",
      baseUrl: trimTrailingSlash(baseUrl),
      apiKey,
      model: env.EMBEDDING_MODEL ?? "gemini-embedding-001",
      dimensions: env.EMBEDDING_DIMENSIONS,
      batchSize: env.EMBEDDING_BATCH_SIZE,
      maxChunks: env.EMBEDDING_MAX_CHUNKS
    };
  }

  const apiKey =
    env.EMBEDDING_API_KEY ??
    env.OPENAI_API_KEY ??
    ((env.AI_PROVIDER === "openai" || env.AI_PROVIDER === "openai-compatible")
      ? env.AI_API_KEY
      : undefined);
  if (!apiKey) return null;

  const baseUrl =
    env.EMBEDDING_BASE_URL ??
    env.OPENAI_BASE_URL ??
    ((env.AI_PROVIDER === "openai" || env.AI_PROVIDER === "openai-compatible")
      ? env.AI_BASE_URL
      : undefined) ??
    "https://api.openai.com/v1";

  return {
    provider: "openai-compatible",
    baseUrl: trimTrailingSlash(baseUrl),
    apiKey,
    model: env.EMBEDDING_MODEL ?? "text-embedding-3-small",
    dimensions: env.EMBEDDING_DIMENSIONS,
    batchSize: env.EMBEDDING_BATCH_SIZE,
    maxChunks: env.EMBEDDING_MAX_CHUNKS
  };
}

export function isEmbeddingEnabled() {
  return Boolean(getEmbeddingConfig());
}

export async function embedTexts(texts: string[]): Promise<number[][]> {
  const config = getEmbeddingConfig();
  if (!config || !texts.length) return [];

  const vectors: number[][] = [];
  for (let start = 0; start < texts.length; start += config.batchSize) {
    const batch = texts.slice(start, start + config.batchSize);
    const response = await fetch(`${config.baseUrl}/embeddings`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${config.apiKey}`
      },
      body: JSON.stringify({
        model: config.model,
        input: batch,
        ...(config.dimensions > 0 ? { dimensions: config.dimensions } : {})
      }),
      dispatcher: getProxyDispatcher(),
      signal: AbortSignal.timeout(env.EMBEDDING_TIMEOUT_MS)
    } as RequestInit & { dispatcher?: ProxyAgent });

    if (!response.ok) {
      const body = await response.text();
      throw new Error(
        `Embedding provider failed: ${response.status} ${truncate(body, 400)}`
      );
    }

    const payload = await response.json() as {
      data?: Array<{ index?: number; embedding?: number[] }>;
    };
    if (!Array.isArray(payload.data) || payload.data.length !== batch.length) {
      throw new Error("Embedding provider returned an invalid response");
    }

    const sorted = [...payload.data].sort(
      (left, right) => (left.index ?? 0) - (right.index ?? 0)
    );
    for (const item of sorted) {
      if (
        !Array.isArray(item.embedding) ||
        !item.embedding.length ||
        !item.embedding.every((value) => typeof value === "number")
      ) {
        throw new Error("Embedding provider returned an invalid vector");
      }
      vectors.push(item.embedding);
    }
  }

  return vectors;
}

export async function embedQuery(text: string) {
  const vectors = await embedTexts([text]);
  return vectors[0] ?? null;
}

export function cosineSimilarity(left: number[], right: number[]) {
  if (!left.length || left.length !== right.length) return 0;

  let dot = 0;
  let leftNorm = 0;
  let rightNorm = 0;
  for (let index = 0; index < left.length; index += 1) {
    dot += left[index] * right[index];
    leftNorm += left[index] * left[index];
    rightNorm += right[index] * right[index];
  }

  const denominator = Math.sqrt(leftNorm) * Math.sqrt(rightNorm);
  return denominator > 0 ? dot / denominator : 0;
}

function getProxyDispatcher() {
  const proxyUrl =
    process.env.HTTPS_PROXY ??
    process.env.HTTP_PROXY ??
    process.env.https_proxy ??
    process.env.http_proxy;

  if (!proxyUrl) return undefined;
  proxyDispatcher ??= new ProxyAgent(proxyUrl);
  return proxyDispatcher;
}

function trimTrailingSlash(value: string) {
  return value.replace(/\/+$/, "");
}

function truncate(value: string, maxLength: number) {
  return value.length > maxLength ? `${value.slice(0, maxLength)}...` : value;
}
