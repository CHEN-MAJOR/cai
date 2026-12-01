import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { resolveUser } from "../../lib/identity.js";
import { testAiConnection } from "./ai.service.js";
import {
  AiSelectionError,
  getAiModelCatalog,
  resolveAiSelection
} from "./providers.js";

const testModelSchema = z.object({
  provider: z.string().min(1).max(40),
  model: z.string().min(1).max(120)
});

export async function aiRoutes(app: FastifyInstance) {
  app.get("/models", async () => getAiModelCatalog());

  app.post("/test", { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } }, async (request, reply) => {
    await resolveUser(request);
    const body = testModelSchema.safeParse(request.body);
    if (!body.success) {
      return reply.code(400).send({ error: "请选择要测试的供应商和模型。" });
    }

    try {
      const modelConfig = resolveAiSelection(body.data.provider, body.data.model);
      return await testAiConnection(modelConfig);
    } catch (error) {
      if (error instanceof AiSelectionError) {
        return reply.code(400).send({ error: error.message });
      }
      request.log.error(error);
      return reply.code(500).send({ error: "连接测试失败。" });
    }
  });
}
