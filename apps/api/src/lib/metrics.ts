import {
  collectDefaultMetrics,
  Counter,
  Gauge,
  Histogram,
  Registry
} from "prom-client";

export const metricsRegistry = new Registry();

collectDefaultMetrics({
  register: metricsRegistry,
  prefix: "cai_"
});

export const httpRequests = new Counter({
  name: "cai_http_requests_total",
  help: "Total HTTP requests handled by the API.",
  labelNames: ["method", "route", "status"] as const,
  registers: [metricsRegistry]
});

export const httpDuration = new Histogram({
  name: "cai_http_request_duration_seconds",
  help: "HTTP request duration in seconds.",
  labelNames: ["method", "route"] as const,
  buckets: [0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60, 120, 300],
  registers: [metricsRegistry]
});

export const aiRequests = new Counter({
  name: "cai_ai_requests_total",
  help: "Total AI chat requests.",
  labelNames: ["provider", "model", "status"] as const,
  registers: [metricsRegistry]
});

export const aiDuration = new Histogram({
  name: "cai_ai_request_duration_seconds",
  help: "AI chat request duration in seconds.",
  labelNames: ["provider", "model"] as const,
  buckets: [0.1, 0.25, 0.5, 1, 2.5, 5, 10, 20, 30, 60, 120],
  registers: [metricsRegistry]
});

export const aiTokens = new Counter({
  name: "cai_ai_tokens_total",
  help: "AI tokens reported by providers.",
  labelNames: ["provider", "model", "type"] as const,
  registers: [metricsRegistry]
});

export const quotaRejections = new Counter({
  name: "cai_quota_rejections_total",
  help: "Requests rejected because a quota was exhausted.",
  labelNames: ["scope"] as const,
  registers: [metricsRegistry]
});

export const dependencyUp = new Gauge({
  name: "cai_dependency_up",
  help: "Whether a required dependency is reachable (1 up, 0 down).",
  labelNames: ["dependency"] as const,
  registers: [metricsRegistry]
});

export async function renderMetrics() {
  return metricsRegistry.metrics();
}

export function metricsContentType() {
  return metricsRegistry.contentType;
}

export function recordAiUsage(input: {
  provider: string;
  model: string;
  status: "success" | "error";
  durationMs: number;
  promptTokens?: number | null;
  completionTokens?: number | null;
  totalTokens?: number | null;
}) {
  aiRequests.inc({ provider: input.provider, model: input.model, status: input.status });
  aiDuration.observe({ provider: input.provider, model: input.model }, input.durationMs / 1000);
  if (input.promptTokens) {
    aiTokens.inc({ provider: input.provider, model: input.model, type: "prompt" }, input.promptTokens);
  }
  if (input.completionTokens) {
    aiTokens.inc({ provider: input.provider, model: input.model, type: "completion" }, input.completionTokens);
  }
  if (input.totalTokens) {
    aiTokens.inc({ provider: input.provider, model: input.model, type: "total" }, input.totalTokens);
  }
}
