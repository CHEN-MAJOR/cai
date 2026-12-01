import type { FastifyInstance } from "fastify";
import { env } from "../../config/env.js";
import { dependencyUp } from "../../lib/metrics.js";
import { prisma } from "../../lib/prisma.js";
import { checkRedis } from "../../lib/redis.js";

export async function healthRoutes(app: FastifyInstance) {
  app.get("/", async () => ({
    ok: true,
    service: "cai-api"
  }));

  app.get("/live", async () => ({
    ok: true,
    service: "cai-api"
  }));

  app.get("/ready", async (_request, reply) => {
    let database = false;
    try {
      await prisma.$queryRaw`SELECT 1`;
      database = true;
    } catch {
      database = false;
    }
    dependencyUp.set({ dependency: "database" }, database ? 1 : 0);

    const redis = await checkRedis();
    if (redis !== null) {
      dependencyUp.set({ dependency: "redis" }, redis ? 1 : 0);
    }

    const redisReady = redis === null || redis || !env.REDIS_REQUIRED;
    const ok = database && redisReady;
    return reply.code(ok ? 200 : 503).send({
      ok,
      service: "cai-api",
      checks: {
        database: database ? "connected" : "unavailable",
        redis: redis === null ? "not_configured" : redis ? "connected" : "unavailable"
      }
    });
  });

  app.get("/db", async (_request, reply) => {
    try {
      await prisma.$queryRaw`SELECT 1`;
      return {
        ok: true,
        database: "connected"
      };
    } catch (error) {
      requestLogError(reply, error);
      return reply.code(503).send({
        ok: false,
        database: "unavailable"
      });
    }
  });
}

function requestLogError(reply: { log?: { error: (error: unknown) => void } }, error: unknown) {
  reply.log?.error(error);
}
