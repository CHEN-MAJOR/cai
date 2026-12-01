import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { resolveUser } from "../../lib/identity.js";
import { fetchWebPage, getWebSearchStatus, searchWeb } from "./web-search.js";

const searchSchema = z.object({
  query: z.string().trim().min(1).max(2_000),
  limit: z.number().int().min(1).max(10).optional()
});
const fetchSchema = z.object({
  url: z.string().url().max(2_000)
});

export async function webRoutes(app: FastifyInstance) {
  app.get("/web/status", async () => getWebSearchStatus());

  app.post(
    "/web/search",
    { config: { rateLimit: { max: 20, timeWindow: "1 minute" } } },
    async (request, reply) => {
      await resolveUser(request);
      const body = searchSchema.safeParse(request.body);
      if (!body.success) return reply.code(400).send({ error: "搜索参数无效。" });

      const status = getWebSearchStatus();
      if (!status.enabled) {
        return reply.code(400).send({ error: "尚未配置联网搜索服务。" });
      }

      try {
        const results = await searchWeb(
          body.data.query,
          body.data.limit ?? status.maxResults
        );
        return {
          results: results.map(({ content, ...result }) => result)
        };
      } catch (error) {
        request.log.warn(error);
        return reply.code(502).send({ error: "联网搜索失败，请稍后重试。" });
      }
    }
  );

  app.post(
    "/web/fetch",
    { config: { rateLimit: { max: 20, timeWindow: "1 minute" } } },
    async (request, reply) => {
      await resolveUser(request);
      const body = fetchSchema.safeParse(request.body);
      if (!body.success) return reply.code(400).send({ error: "网址格式无效。" });

      try {
        return { page: await fetchWebPage(body.data.url) };
      } catch (error) {
        request.log.warn(error);
        return reply.code(400).send({ error: "无法读取该网页，请确认网址可公开访问。" });
      }
    }
  );
}
