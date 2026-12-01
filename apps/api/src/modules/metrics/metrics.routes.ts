import type { FastifyInstance } from "fastify";
import { env } from "../../config/env.js";
import { metricsContentType, renderMetrics } from "../../lib/metrics.js";

export async function metricsRoutes(app: FastifyInstance) {
  app.get("/metrics", async (request, reply) => {
    if (env.METRICS_TOKEN) {
      const authorization = request.headers.authorization;
      if (authorization !== `Bearer ${env.METRICS_TOKEN}`) {
        return reply.code(401).send({ error: "指标访问未授权。" });
      }
    }
    reply.type(metricsContentType());
    return renderMetrics();
  });
}
