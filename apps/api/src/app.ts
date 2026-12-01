import cors from "@fastify/cors";
import cookie from "@fastify/cookie";
import helmet from "@fastify/helmet";
import fastify from "fastify";
import { randomUUID } from "node:crypto";
import rateLimit from "@fastify/rate-limit";
import { allowedOrigins, env } from "./config/env.js";
import { csrfTokenIsValid, cookieSecure, SESSION_COOKIE } from "./lib/auth.js";
import { httpDuration, httpRequests } from "./lib/metrics.js";
import { captureException } from "./lib/monitoring.js";
import { closeRedis, getRateLimitRedis } from "./lib/redis.js";
import { chatRoutes } from "./modules/chat/chat.routes.js";
import { healthRoutes } from "./modules/health/health.routes.js";
import { metricsRoutes } from "./modules/metrics/metrics.routes.js";
import { workspaceRoutes } from "./modules/workspace/workspace.routes.js";
import { attachmentRoutes } from "./modules/attachment/attachment.routes.js";
import { authRoutes } from "./modules/auth/auth.routes.js";
import { aiRoutes } from "./modules/ai/ai.routes.js";
import { usageRoutes } from "./modules/usage/usage.routes.js";
import { knowledgeRoutes } from "./modules/knowledge/knowledge.routes.js";
import { webRoutes } from "./modules/web/web.routes.js";
import multipart from "@fastify/multipart";

const unsafeMethods = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const normalizedOrigins = new Set(
  allowedOrigins.map((origin) => normalizeOrigin(origin)).filter(Boolean)
);
const requestIdPattern = /^[A-Za-z0-9._:-]{8,128}$/;

export async function buildApp() {
  const app = fastify({
    trustProxy: env.TRUST_PROXY,
    genReqId: (request) => {
      const incoming = request.headers["x-request-id"];
      return typeof incoming === "string" && requestIdPattern.test(incoming)
        ? incoming
        : randomUUID();
    },
    logger: {
      level: env.NODE_ENV === "development" ? "info" : "warn"
    }
  });

  await app.register(cookie);
  await app.register(helmet, {
    contentSecurityPolicy: false,
    crossOriginEmbedderPolicy: false,
    crossOriginResourcePolicy: { policy: "cross-origin" },
    xFrameOptions: { action: "deny" },
    hsts: env.NODE_ENV === "production"
      ? { maxAge: 15552000, includeSubDomains: true }
      : false
  });
  await app.register(cors, {
    origin: allowedOrigins,
    credentials: true,
    methods: ["GET", "HEAD", "POST", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization", "x-user-id", "x-csrf-token", "x-request-id"]
  });
  await app.register(multipart, {
    limits: { fileSize: 10 * 1024 * 1024, files: 1 }
  });
  const redis = getRateLimitRedis();
  await app.register(rateLimit, {
    global: true,
    max: 300,
    timeWindow: "1 minute",
    allowList: (request) => request.url.startsWith("/health") || request.url.startsWith("/metrics"),
    ...(redis ? { redis, skipOnError: true, nameSpace: "cai-rate-limit-" } : {}),
    errorResponseBuilder: (_request, context) => ({
      statusCode: 429,
      error: "请求过于频繁，请稍后再试。",
      message: `请在 ${context.after} 后重试。`
    })
  });

  app.addHook("onRequest", async (request, reply) => {
    if (!unsafeMethods.has(request.method)) return;

    const origin = headerValue(request.headers.origin);
    const referer = headerValue(request.headers.referer);
    const requestOrigin = origin ?? originFromReferer(referer);
    if (requestOrigin && !normalizedOrigins.has(normalizeOrigin(requestOrigin))) {
      return reply.code(403).send({ error: "请求来源无效。" });
    }

    if (request.cookies[SESSION_COOKIE] && !csrfTokenIsValid(request)) {
      return reply.code(403).send({ error: "请求校验失败，请刷新页面后重试。" });
    }
  });

  app.addHook("onSend", async (request, reply, payload) => {
    reply.header("x-request-id", request.id);
    if (request.url.startsWith("/api/auth")) {
      reply.header("cache-control", "no-store");
    }
    return payload;
  });

  app.addHook("onResponse", async (request, reply) => {
    const route = request.routeOptions?.url ?? "unmatched";
    const labels = { method: request.method, route };
    httpRequests.inc({ ...labels, status: String(reply.statusCode) });
    httpDuration.observe(labels, reply.elapsedTime / 1000);
  });

  app.addHook("onClose", async () => {
    await closeRedis();
  });

  app.setErrorHandler((error, request, reply) => {
    const err = error as Error & { statusCode?: number };
    const statusCode = typeof err.statusCode === "number" && err.statusCode >= 400
      ? err.statusCode
      : 500;
    if (statusCode >= 500) {
      request.log.error({ err }, "request failed");
      captureException(err, {
        requestId: request.id,
        method: request.method,
        route: request.routeOptions?.url ?? request.url
      });
    }
    reply.code(statusCode).send({
      error: statusCode >= 500 ? "服务器内部错误。" : err.message
    });
  });

  await app.register(healthRoutes, { prefix: "/health" });
  await app.register(metricsRoutes);
  await app.register(aiRoutes, { prefix: "/api/ai" });
  await app.register(usageRoutes, { prefix: "/api" });
  await app.register(knowledgeRoutes, { prefix: "/api" });
  await app.register(webRoutes, { prefix: "/api" });
  await app.register(chatRoutes, { prefix: "/api" });
  await app.register(workspaceRoutes, { prefix: "/api" });
  await app.register(attachmentRoutes, { prefix: "/api" });
  await app.register(authRoutes, { prefix: "/api" });

  if (env.NODE_ENV === "production") {
    if (cookieSecure()) {
      app.log.warn("AUTH_COOKIE_SECURE 已开启：请确保站点通过 HTTPS 访问，否则浏览器不会保存登录 Cookie。");
    } else {
      app.log.warn("AUTH_COOKIE_SECURE=false：生产环境使用 HTTP 会降低会话安全性。");
    }
  }

  return app;
}

function headerValue(value: string | string[] | undefined) {
  return Array.isArray(value) ? value[0] : value;
}

function normalizeOrigin(value: string | undefined) {
  if (!value) return "";
  try {
    return new URL(value).origin.toLowerCase();
  } catch {
    return "";
  }
}

function originFromReferer(referer: string | undefined) {
  if (!referer) return undefined;
  try {
    return new URL(referer).origin;
  } catch {
    return undefined;
  }
}
