import type {
  KnowledgeBaseSummary,
  KnowledgeDocumentSummary
} from "@cai/shared";
import type { KnowledgeBase, KnowledgeDocument, Prisma } from "@prisma/client";
import type { FastifyInstance } from "fastify";
import { randomUUID } from "node:crypto";
import { mkdir, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import {
  chunkText,
  extractText,
  sanitizeFilename,
  supportedExtensions,
  validateFileSignature
} from "../../lib/file-text.js";
import { resolveUser } from "../../lib/identity.js";
import { enqueueDocumentIndexing } from "../../lib/jobs.js";
import { prisma } from "../../lib/prisma.js";
import { assertStorageQuota } from "../../lib/storage.js";
import { embedTexts, getEmbeddingConfig } from "./embedding.js";
import { retrieveKnowledge } from "./retrieval.js";

const knowledgeParams = z.object({ id: z.string().min(1).max(191) });
const documentParams = z.object({
  id: z.string().min(1).max(191),
  documentId: z.string().min(1).max(191)
});
const createKnowledgeBaseSchema = z.object({
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(500).optional()
});
const updateKnowledgeBaseSchema = createKnowledgeBaseSchema
  .partial()
  .refine((value) => Object.keys(value).length > 0);
const createTextDocumentSchema = z.object({
  name: z.string().trim().min(1).max(191),
  content: z.string().trim().min(1).max(500_000)
});
const searchSchema = z.object({
  query: z.string().trim().min(1).max(2_000),
  limit: z.number().int().min(1).max(10).optional()
});
const reindexSchema = z.object({
  force: z.boolean().optional()
});

const knowledgeUploadDirectory = path.resolve(
  process.cwd(),
  "uploads",
  "knowledge"
);

export async function knowledgeRoutes(app: FastifyInstance) {
  app.get("/knowledge-bases", async (request) => {
    const user = await resolveUser(request);
    const bases = await prisma.knowledgeBase.findMany({
      where: { userId: user.id },
      orderBy: { updatedAt: "desc" },
      include: { _count: { select: { documents: true, chunks: true } } }
    });
    return { knowledgeBases: bases.map(mapKnowledgeBase) };
  });

  app.get("/knowledge-bases/:id", async (request, reply) => {
    const user = await resolveUser(request);
    const params = knowledgeParams.safeParse(request.params);
    if (!params.success) return reply.code(400).send({ error: "知识库参数无效。" });

    const base = await prisma.knowledgeBase.findFirst({
      where: { id: params.data.id, userId: user.id },
      include: {
        _count: { select: { documents: true, chunks: true } },
        documents: {
          orderBy: { createdAt: "desc" },
          include: { _count: { select: { chunks: true } } }
        }
      }
    });
    if (!base) return reply.code(404).send({ error: "知识库不存在。" });

    const embeddingConfig = getEmbeddingConfig();
    const embeddingEnabled = Boolean(
      embeddingConfig && embeddingConfig.maxChunks > 0
    );
    const embeddedChunkCount = await prisma.knowledgeChunk.count({
      where: { knowledgeBaseId: base.id, embeddingModel: { not: null } }
    });

    return {
      knowledgeBase: {
        ...mapKnowledgeBase(base),
        documents: base.documents.map(mapKnowledgeDocument),
        embeddingEnabled,
        embeddedChunkCount,
        embeddingModel: embeddingEnabled ? embeddingConfig?.model ?? null : null
      }
    };
  });

  app.post("/knowledge-bases", async (request, reply) => {
    const user = await resolveUser(request);
    const body = createKnowledgeBaseSchema.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: "知识库名称无效。" });

    const base = await prisma.knowledgeBase.create({
      data: {
        userId: user.id,
        name: body.data.name,
        description: body.data.description || null
      }
    });
    return reply.code(201).send({
      knowledgeBase: mapKnowledgeBase({ ...base, _count: { documents: 0, chunks: 0 } })
    });
  });

  app.patch("/knowledge-bases/:id", async (request, reply) => {
    const user = await resolveUser(request);
    const params = knowledgeParams.safeParse(request.params);
    const body = updateKnowledgeBaseSchema.safeParse(request.body);
    if (!params.success || !body.success) {
      return reply.code(400).send({ error: "知识库更新参数无效。" });
    }

    const updated = await prisma.knowledgeBase.updateMany({
      where: { id: params.data.id, userId: user.id },
      data: {
        ...body.data,
        description: body.data.description === undefined
          ? undefined
          : body.data.description || null
      }
    });
    if (!updated.count) return reply.code(404).send({ error: "知识库不存在。" });

    const base = await prisma.knowledgeBase.findUniqueOrThrow({
      where: { id: params.data.id },
      include: { _count: { select: { documents: true, chunks: true } } }
    });
    return { knowledgeBase: mapKnowledgeBase(base) };
  });

  app.delete("/knowledge-bases/:id", async (request, reply) => {
    const user = await resolveUser(request);
    const params = knowledgeParams.safeParse(request.params);
    if (!params.success) return reply.code(400).send({ error: "知识库参数无效。" });

    const base = await prisma.knowledgeBase.findFirst({
      where: { id: params.data.id, userId: user.id },
      include: { documents: { select: { storagePath: true } } }
    });
    if (!base) return reply.code(404).send({ error: "知识库不存在。" });

    await prisma.knowledgeBase.delete({ where: { id: base.id } });
    await Promise.all(
      base.documents.map((document) => safeUnlink(document.storagePath))
    );
    return reply.code(204).send();
  });

  app.post(
    "/knowledge-bases/:id/documents",
    { config: { rateLimit: { max: 20, timeWindow: "1 minute" } } },
    async (request, reply) => {
      const user = await resolveUser(request);
      const params = knowledgeParams.safeParse(request.params);
      if (!params.success) return reply.code(400).send({ error: "知识库参数无效。" });

      const base = await prisma.knowledgeBase.findFirst({
        where: { id: params.data.id, userId: user.id },
        select: { id: true }
      });
      if (!base) return reply.code(404).send({ error: "知识库不存在。" });

      const part = await request.file();
      if (!part) return reply.code(400).send({ error: "请选择需要上传的文件。" });

      const extension = path.extname(part.filename).toLowerCase();
      if (!supportedExtensions.has(extension)) {
        return reply.code(415).send({ error: "支持 PDF、DOCX、XLSX、TXT、Markdown、CSV、JSON 和 LOG 文件。" });
      }

      const buffer = await part.toBuffer().catch(() => null);
      if (!buffer) return reply.code(413).send({ error: "文件不能超过 10MB。" });
      if (!buffer.length) return reply.code(400).send({ error: "文件内容为空。" });

      const signatureError = validateFileSignature(buffer, extension);
      if (signatureError) return reply.code(415).send({ error: signatureError });

      await assertStorageQuota(user.id, buffer.length);

      await mkdir(knowledgeUploadDirectory, { recursive: true });
      const storageName = `${randomUUID()}${extension}`;
      const storagePath = path.join(knowledgeUploadDirectory, storageName);
      await writeFile(storagePath, buffer);

      try {
        const extractedText = (await extractText(buffer, extension)).slice(
          0,
          500_000
        );
        const chunks = chunkText(extractedText);
        const chunkRecords = prepareChunks(chunks);
        const document = await prisma.$transaction(async (transaction) => {
          const created = await transaction.knowledgeDocument.create({
            data: {
              knowledgeBaseId: base.id,
              userId: user.id,
              name: sanitizeFilename(part.filename),
              mimeType: part.mimetype || "application/octet-stream",
              size: buffer.length,
              storagePath,
              extractedText,
              status: shouldIndexChunks(chunkRecords.length) ? "PROCESSING" : "READY"
            }
          });
          if (chunkRecords.length) {
            await transaction.knowledgeChunk.createMany({
              data: chunkRecords.map((record, index) => ({
                knowledgeBaseId: base.id,
                documentId: created.id,
                chunkIndex: index,
                content: record.content,
                embedding: record.embedding,
                embeddingModel: record.embeddingModel
              }))
            });
          }
          return { ...created, chunkCount: chunkRecords.length };
        });
        if (shouldIndexChunks(chunkRecords.length)) {
          await enqueueDocumentIndexing(document.id, request.log);
        }
        return reply.code(201).send({ document: mapDocumentWithCount(document) });
      } catch (error) {
        await unlink(storagePath).catch(() => undefined);
        request.log.warn(error);
        return reply.code(422).send({ error: "无法解析该文件，请确认文件没有损坏或加密。" });
      }
    }
  );

  app.post(
    "/knowledge-bases/:id/text",
    { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } },
    async (request, reply) => {
      const user = await resolveUser(request);
      const params = knowledgeParams.safeParse(request.params);
      const body = createTextDocumentSchema.safeParse(request.body);
      if (!params.success || !body.success) {
        return reply.code(400).send({ error: "文本内容无效。" });
      }

      const base = await prisma.knowledgeBase.findFirst({
        where: { id: params.data.id, userId: user.id },
        select: { id: true }
      });
      if (!base) return reply.code(404).send({ error: "知识库不存在。" });

      const textSize = Buffer.byteLength(body.data.content, "utf8");
      await assertStorageQuota(user.id, textSize);

      const chunks = chunkText(body.data.content);
      const chunkRecords = prepareChunks(chunks);
      const document = await prisma.$transaction(async (transaction) => {
        const created = await transaction.knowledgeDocument.create({
          data: {
            knowledgeBaseId: base.id,
            userId: user.id,
            name: body.data.name,
            mimeType: "text/plain",
            size: textSize,
            extractedText: body.data.content,
            status: shouldIndexChunks(chunkRecords.length) ? "PROCESSING" : "READY"
          }
        });
        if (chunkRecords.length) {
          await transaction.knowledgeChunk.createMany({
            data: chunkRecords.map((record, index) => ({
              knowledgeBaseId: base.id,
              documentId: created.id,
              chunkIndex: index,
              content: record.content,
              embedding: record.embedding,
              embeddingModel: record.embeddingModel
            }))
          });
        }
        return { ...created, chunkCount: chunkRecords.length };
      });
      if (shouldIndexChunks(chunkRecords.length)) {
        await enqueueDocumentIndexing(document.id, request.log);
      }

      return reply.code(201).send({ document: mapDocumentWithCount(document) });
    }
  );

  app.delete("/knowledge-bases/:id/documents/:documentId", async (request, reply) => {
    const user = await resolveUser(request);
    const params = documentParams.safeParse(request.params);
    if (!params.success) return reply.code(400).send({ error: "文档参数无效。" });

    const document = await prisma.knowledgeDocument.findFirst({
      where: {
        id: params.data.documentId,
        knowledgeBaseId: params.data.id,
        userId: user.id
      },
      select: { id: true, storagePath: true }
    });
    if (!document) return reply.code(404).send({ error: "文档不存在。" });

    await prisma.knowledgeDocument.delete({ where: { id: document.id } });
    await safeUnlink(document.storagePath);
    return reply.code(204).send();
  });

  app.post(
    "/knowledge-bases/:id/reindex",
    { config: { rateLimit: { max: 5, timeWindow: "1 minute" } } },
    async (request, reply) => {
      const user = await resolveUser(request);
      const params = knowledgeParams.safeParse(request.params);
      const body = reindexSchema.safeParse(request.body ?? {});
      if (!params.success || !body.success) {
        return reply.code(400).send({ error: "重建索引参数无效。" });
      }

      const config = getEmbeddingConfig();
      if (!config || config.maxChunks <= 0) {
        return reply.code(400).send({ error: "尚未配置 Embedding 服务。" });
      }

      const base = await prisma.knowledgeBase.findFirst({
        where: { id: params.data.id, userId: user.id },
        select: { id: true }
      });
      if (!base) return reply.code(404).send({ error: "知识库不存在。" });

      const chunks = await prisma.knowledgeChunk.findMany({
        where: {
          knowledgeBaseId: base.id,
          ...(body.data.force ? {} : { embeddingModel: null })
        },
        orderBy: [{ documentId: "asc" }, { chunkIndex: "asc" }],
        take: config.maxChunks,
        select: { id: true, content: true }
      });

      if (!chunks.length) {
        return {
          embedded: 0,
          model: config.model,
          ...(await getIndexCounts(base.id))
        };
      }

      try {
        const vectors = await embedTexts(chunks.map((chunk) => chunk.content));
        if (vectors.length !== chunks.length) {
          throw new Error("Embedding response count mismatch");
        }

        for (let start = 0; start < chunks.length; start += 20) {
          const batch = chunks.slice(start, start + 20);
          await prisma.$transaction(
            batch.map((chunk, index) =>
              prisma.knowledgeChunk.update({
                where: { id: chunk.id },
                data: {
                  embedding: vectors[start + index] as unknown as Prisma.InputJsonValue,
                  embeddingModel: config.model
                }
              })
            )
          );
        }

        return {
          embedded: chunks.length,
          model: config.model,
          ...(await getIndexCounts(base.id))
        };
      } catch (error) {
        request.log.warn(error);
        return reply.code(502).send({
          error: "生成语义索引失败，请检查 Embedding 配置或额度。"
        });
      }
    }
  );

  app.post(
    "/knowledge-bases/:id/search",
    { config: { rateLimit: { max: 60, timeWindow: "1 minute" } } },
    async (request, reply) => {
      const user = await resolveUser(request);
      const params = knowledgeParams.safeParse(request.params);
      const body = searchSchema.safeParse(request.body);
      if (!params.success || !body.success) {
        return reply.code(400).send({ error: "搜索参数无效。" });
      }

      const base = await prisma.knowledgeBase.findFirst({
        where: { id: params.data.id, userId: user.id },
        select: { id: true }
      });
      if (!base) return reply.code(404).send({ error: "知识库不存在。" });

      const citations = await retrieveKnowledge(
        base.id,
        body.data.query,
        body.data.limit ?? 5
      );
      return { citations };
    }
  );
}

type ChunkRecord = {
  content: string;
  embedding?: Prisma.InputJsonValue;
  embeddingModel: string | null;
};

function prepareChunks(chunks: string[]): ChunkRecord[] {
  return chunks.map((content) => ({
    content,
    embeddingModel: null
  }));
}

function shouldIndexChunks(chunkCount: number) {
  if (!chunkCount) return false;
  const config = getEmbeddingConfig();
  return Boolean(config && config.maxChunks > 0);
}

async function getIndexCounts(knowledgeBaseId: string) {
  const [chunkCount, embeddedChunkCount] = await Promise.all([
    prisma.knowledgeChunk.count({ where: { knowledgeBaseId } }),
    prisma.knowledgeChunk.count({
      where: { knowledgeBaseId, embeddingModel: { not: null } }
    })
  ]);
  return { chunkCount, embeddedChunkCount };
}

function mapKnowledgeBase(
  base: KnowledgeBase & { _count: { documents: number; chunks: number } }
): KnowledgeBaseSummary {
  return {
    id: base.id,
    name: base.name,
    description: base.description,
    documentCount: base._count.documents,
    chunkCount: base._count.chunks,
    createdAt: base.createdAt.toISOString(),
    updatedAt: base.updatedAt.toISOString()
  };
}

function mapKnowledgeDocument(
  document: KnowledgeDocument & { _count: { chunks: number } }
): KnowledgeDocumentSummary {
  return {
    id: document.id,
    name: document.name,
    mimeType: document.mimeType,
    size: document.size,
    status: document.status as KnowledgeDocumentSummary["status"],
    chunkCount: document._count.chunks,
    createdAt: document.createdAt.toISOString()
  };
}

function mapDocumentWithCount(
  document: KnowledgeDocument & { chunkCount: number }
): KnowledgeDocumentSummary {
  return {
    id: document.id,
    name: document.name,
    mimeType: document.mimeType,
    size: document.size,
    status: document.status as KnowledgeDocumentSummary["status"],
    chunkCount: document.chunkCount,
    createdAt: document.createdAt.toISOString()
  };
}

async function safeUnlink(storagePath: string | null) {
  if (storagePath) await unlink(storagePath).catch(() => undefined);
}
