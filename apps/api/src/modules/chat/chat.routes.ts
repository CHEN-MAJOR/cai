import type {
  ChatMessage,
  ChatRole,
  ChatStreamEvent,
  ConversationSummary,
  KnowledgeCitation,
  ToolCallTrace,
  WebCitation
} from "@cai/shared";
import type { Attachment, Conversation, Message, MessageRole, Prisma } from "@prisma/client";
import { createHash, randomBytes } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { allowedOrigins, env } from "../../config/env.js";
import { resolveUser } from "../../lib/identity.js";
import { getStoredFile } from "../../lib/object-storage.js";
import { recordAiUsage } from "../../lib/metrics.js";
import { captureException } from "../../lib/monitoring.js";
import { prisma } from "../../lib/prisma.js";
import { type AiChatMessage, type AiUsage, streamAiResponse } from "../ai/ai.service.js";
import { AiSelectionError, resolveAiSelection, type AiModelConfig } from "../ai/providers.js";
import { retrieveKnowledge } from "../knowledge/retrieval.js";
import { assertWeeklyTokenQuota } from "../usage/quota.js";
import { gatherWebSources, type WebSource } from "../web/web-search.js";
import { streamChatWithTools } from "../tools/tool-loop.js";
import { buildToolDefinitions, executeTool, type ToolContext } from "../tools/tools.js";

const idParams = z.object({ id: z.string().min(1).max(191) });
const conversationFilterSchema = z.enum(["active", "favorites", "archived"]);
const conversationListQuery = z.object({
  q: z.string().trim().max(200).optional(),
  filter: conversationFilterSchema.default("active"),
  groupId: z.string().min(1).max(191).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).default(0)
});
const messagePageQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  before: z.string().min(1).max(191).optional()
});
const createConversationSchema = z.object({
  title: z.string().trim().min(1).max(120).optional(),
  groupId: z.string().min(1).max(191).nullable().optional()
});
const updateConversationSchema = z
  .object({
    title: z.string().trim().min(1).max(120).optional(),
    isFavorite: z.boolean().optional(),
    isArchived: z.boolean().optional(),
    groupId: z.string().min(1).max(191).nullable().optional(),
    aiProvider: z.string().min(1).max(40).optional(),
    aiModel: z.string().min(1).max(120).optional(),
    knowledgeBaseId: z.string().min(1).max(191).nullable().optional()
  })
  .refine((value) => Object.keys(value).length > 0);
const bulkConversationIdsSchema = z.object({
  ids: z.array(z.string().min(1).max(191)).min(1).max(200)
});
const bulkUpdateConversationsSchema = bulkConversationIdsSchema
  .extend({
    isFavorite: z.boolean().optional(),
    isArchived: z.boolean().optional(),
    groupId: z.string().min(1).max(191).nullable().optional()
  })
  .refine((value) => value.isFavorite !== undefined || value.isArchived !== undefined || value.groupId !== undefined, {
    message: "没有需要更新的字段。"
  });
const shareCreateSchema = z.object({
  expiresInDays: z.number().int().min(1).max(365).nullable().optional()
});
const shareTokenParams = z.object({
  token: z.string().min(20).max(200)
});
const MAX_CONTEXT_IMAGES = 4;
const MAX_CONTEXT_IMAGE_BYTES = 8 * 1024 * 1024;
const chatStreamRequestSchema = z.object({
  conversationId: z.string().min(1).max(191).optional(),
  message: z.string().trim().min(1).max(50_000),
  attachmentIds: z.array(z.string().min(1).max(191)).max(8).optional(),
  parentMessageId: z.string().min(1).max(191).optional(),
  replaceFromMessageId: z.string().min(1).max(191).optional(),
  regenerateFromMessageId: z.string().min(1).max(191).optional(),
  provider: z.string().min(1).max(40).optional(),
  model: z.string().min(1).max(120).optional(),
  knowledgeBaseId: z.string().min(1).max(191).nullable().optional(),
  webSearch: z.boolean().optional(),
  agent: z.boolean().optional(),
  temperature: z.number().min(0).max(2).optional(),
  maxTokens: z.number().int().min(1).max(100_000).optional()
});

export async function chatRoutes(app: FastifyInstance) {
  app.get("/conversations", async (request, reply) => {
    const user = await resolveUser(request);
    const query = conversationListQuery.safeParse(request.query);
    if (!query.success) return reply.code(400).send({ error: "搜索参数无效。" });

    const keyword = query.data.q?.trim();
    const { filter, groupId, limit, offset } = query.data;
    const where: Prisma.ConversationWhereInput = {
      userId: user.id,
      ...(filter === "favorites"
        ? { isFavorite: true, isArchived: false }
        : filter === "archived"
          ? { isArchived: true }
          : { isArchived: false }),
      ...(groupId ? { groupId } : {}),
      ...(keyword
        ? {
            OR: [{ title: { contains: keyword } }, { messages: { some: { content: { contains: keyword } } } }]
          }
        : {})
    };
    const [rows, total, groupRows] = await Promise.all([
      prisma.conversation.findMany({
        where,
        orderBy: [{ isFavorite: "desc" }, { updatedAt: "desc" }, { id: "desc" }],
        skip: offset,
        take: limit + 1
      }),
      prisma.conversation.count({ where }),
      prisma.conversation.groupBy({
        by: ["groupId"],
        where: { userId: user.id },
        _count: { _all: true }
      })
    ]);
    const hasMore = rows.length > limit;
    const pageConversations = rows.slice(0, limit);
    const snippetByConversation = new Map<string, string>();
    if (keyword && pageConversations.length) {
      const matches = await prisma.message.findMany({
        where: {
          conversationId: { in: pageConversations.map((conversation) => conversation.id) },
          content: { contains: keyword }
        },
        orderBy: [{ conversationId: "asc" }, { createdAt: "asc" }],
        distinct: ["conversationId"],
        select: { conversationId: true, content: true }
      });
      for (const match of matches) {
        const snippet = buildSearchSnippet(match.content, keyword);
        if (snippet) snippetByConversation.set(match.conversationId, snippet);
      }
    }
    const conversations = pageConversations.map((conversation) => {
      const summary = mapConversation(conversation);
      const searchSnippet = snippetByConversation.get(conversation.id);
      return searchSnippet ? { ...summary, searchSnippet } : summary;
    });
    const groupCounts: Record<string, number> = {};
    let ungroupedCount = 0;
    for (const group of groupRows) {
      if (group.groupId) groupCounts[group.groupId] = group._count._all;
      else ungroupedCount = group._count._all;
    }
    return {
      conversations,
      hasMore,
      nextOffset: hasMore ? offset + limit : null,
      total,
      filter,
      groupId: groupId ?? null,
      groupCounts,
      ungroupedCount,
      searched: Boolean(keyword)
    };
  });

  app.patch("/conversations/bulk", async (request, reply) => {
    const user = await resolveUser(request);
    const parsed = bulkUpdateConversationsSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    if (parsed.data.groupId && !(await ownsGroup(user.id, parsed.data.groupId))) {
      return reply.code(400).send({ error: "会话分组不存在。" });
    }
    const updated = await prisma.conversation.updateMany({
      where: { id: { in: parsed.data.ids }, userId: user.id },
      data: {
        ...(parsed.data.isFavorite !== undefined ? { isFavorite: parsed.data.isFavorite } : {}),
        ...(parsed.data.isArchived !== undefined ? { isArchived: parsed.data.isArchived } : {}),
        ...(parsed.data.groupId !== undefined ? { groupId: parsed.data.groupId } : {})
      }
    });
    return { updated: updated.count };
  });

  app.delete("/conversations/bulk", async (request, reply) => {
    const user = await resolveUser(request);
    const parsed = bulkConversationIdsSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const deleted = await prisma.conversation.deleteMany({
      where: { id: { in: parsed.data.ids }, userId: user.id }
    });
    return { deleted: deleted.count };
  });

  app.get("/conversations/:id/share", async (request, reply) => {
    const user = await resolveUser(request);
    const parsed = idParams.safeParse(request.params);
    if (!parsed.success) return reply.code(400).send({ error: "会话参数无效。" });
    const conversation = await prisma.conversation.findFirst({
      where: { id: parsed.data.id, userId: user.id },
      select: { id: true }
    });
    if (!conversation) return reply.code(404).send({ error: "会话不存在。" });
    const share = await prisma.conversationShare.findFirst({
      where: {
        conversationId: conversation.id,
        revokedAt: null,
        OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }]
      },
      orderBy: { createdAt: "desc" },
      select: { createdAt: true, expiresAt: true }
    });
    return {
      share: share
        ? { active: true, createdAt: share.createdAt.toISOString(), expiresAt: share.expiresAt?.toISOString() ?? null }
        : { active: false, createdAt: null, expiresAt: null }
    };
  });

  app.post("/conversations/:id/share", async (request, reply) => {
    const user = await resolveUser(request);
    const parsed = idParams.safeParse(request.params);
    if (!parsed.success) return reply.code(400).send({ error: "会话参数无效。" });
    const body = shareCreateSchema.safeParse(request.body ?? {});
    if (!body.success) return reply.code(400).send({ error: body.error.flatten() });
    const conversation = await prisma.conversation.findFirst({
      where: { id: parsed.data.id, userId: user.id },
      select: { id: true }
    });
    if (!conversation) return reply.code(404).send({ error: "会话不存在。" });

    const days = body.data.expiresInDays === undefined ? 7 : body.data.expiresInDays;
    const expiresAt = days === null ? null : new Date(Date.now() + days * 24 * 60 * 60 * 1_000);
    const token = randomBytes(32).toString("base64url");
    const tokenHash = hashShareToken(token);
    const share = await prisma.$transaction(async (tx) => {
      await tx.conversationShare.updateMany({
        where: { conversationId: conversation.id, revokedAt: null },
        data: { revokedAt: new Date() }
      });
      return tx.conversationShare.create({
        data: { conversationId: conversation.id, tokenHash, expiresAt },
        select: { createdAt: true, expiresAt: true }
      });
    });
    return reply.code(201).send({
      share: {
        token,
        url: `${env.APP_PUBLIC_URL.replace(/\/+$/, "")}/share/${token}`,
        createdAt: share.createdAt.toISOString(),
        expiresAt: share.expiresAt?.toISOString() ?? null
      }
    });
  });

  app.delete("/conversations/:id/share", async (request, reply) => {
    const user = await resolveUser(request);
    const parsed = idParams.safeParse(request.params);
    if (!parsed.success) return reply.code(400).send({ error: "会话参数无效。" });
    const conversation = await prisma.conversation.findFirst({
      where: { id: parsed.data.id, userId: user.id },
      select: { id: true }
    });
    if (!conversation) return reply.code(404).send({ error: "会话不存在。" });
    await prisma.conversationShare.updateMany({
      where: { conversationId: conversation.id, revokedAt: null },
      data: { revokedAt: new Date() }
    });
    return reply.code(204).send();
  });

  app.get(
    "/public/shares/:token/attachments/:attachmentId/content",
    { config: { rateLimit: { max: 120, timeWindow: "1 minute" } } },
    async (request, reply) => {
      const params = z
        .object({
          token: z.string().min(20).max(200),
          attachmentId: z.string().min(1).max(191)
        })
        .safeParse(request.params);
      if (!params.success) return reply.code(404).send({ error: "分享链接不存在或已失效。" });

      const share = await prisma.conversationShare.findFirst({
        where: {
          tokenHash: hashShareToken(params.data.token),
          revokedAt: null,
          OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }]
        },
        select: { conversationId: true }
      });
      if (!share) return reply.code(404).send({ error: "分享链接不存在或已失效。" });

      const attachment = await prisma.attachment.findFirst({
        where: {
          id: params.data.attachmentId,
          mimeType: { startsWith: "image/" },
          message: { is: { conversationId: share.conversationId } }
        },
        select: { name: true, mimeType: true, storagePath: true }
      });
      if (!attachment) return reply.code(404).send({ error: "图片不存在。" });

      const buffer = await getStoredFile(attachment.storagePath).catch(() => null);
      if (!buffer) return reply.code(404).send({ error: "图片文件不存在。" });

      reply.header("Content-Type", attachment.mimeType);
      reply.header("Cache-Control", "no-store");
      reply.header("Content-Disposition", `inline; filename*=UTF-8''${encodeURIComponent(attachment.name)}`);
      return reply.send(buffer);
    }
  );

  app.get(
    "/public/shares/:token",
    { config: { rateLimit: { max: 60, timeWindow: "1 minute" } } },
    async (request, reply) => {
      const parsed = shareTokenParams.safeParse(request.params);
      if (!parsed.success) return reply.code(404).send({ error: "分享链接不存在或已失效。" });
      const share = await prisma.conversationShare.findFirst({
        where: {
          tokenHash: hashShareToken(parsed.data.token),
          revokedAt: null,
          OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }]
        },
        select: {
          createdAt: true,
          expiresAt: true,
          conversation: {
            select: {
              title: true,
              createdAt: true,
              updatedAt: true,
              messages: {
                orderBy: { createdAt: "asc" },
                select: {
                  id: true,
                  parentMessageId: true,
                  variantIndex: true,
                  createdAt: true,
                  role: true,
                  content: true,
                  citations: true,
                  webCitations: true,
                  attachments: { select: { id: true, name: true, mimeType: true, size: true } }
                }
              }
            }
          }
        }
      });
      if (!share) return reply.code(404).send({ error: "分享链接不存在或已失效。" });
      reply.header("cache-control", "no-store");
      const messages = buildSharedMessagePath(share.conversation.messages)
        .filter((message) => message.role !== "ASSISTANT" || message.content.trim())
        .map((message) => ({
          role: mapRole(message.role),
          content: message.content,
          createdAt: message.createdAt.toISOString(),
          citations: Array.isArray(message.citations) ? (message.citations as unknown as KnowledgeCitation[]) : [],
          webCitations: Array.isArray(message.webCitations) ? (message.webCitations as unknown as WebCitation[]) : [],
          attachments: message.attachments.map((file) => ({
            id: file.id,
            name: file.name,
            mimeType: file.mimeType,
            size: file.size
          }))
        }));
      return {
        share: {
          title: share.conversation.title,
          createdAt: share.createdAt.toISOString(),
          expiresAt: share.expiresAt?.toISOString() ?? null
        },
        conversation: {
          title: share.conversation.title,
          createdAt: share.conversation.createdAt.toISOString(),
          updatedAt: share.conversation.updatedAt.toISOString()
        },
        messages
      };
    }
  );

  app.post("/conversations", async (request, reply) => {
    const user = await resolveUser(request);
    const parsed = createConversationSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    if (parsed.data.groupId && !(await ownsGroup(user.id, parsed.data.groupId))) {
      return reply.code(400).send({ error: "会话分组不存在。" });
    }
    const conversation = await prisma.conversation.create({
      data: { userId: user.id, title: parsed.data.title ?? "新的对话", groupId: parsed.data.groupId }
    });
    return reply.code(201).send({ conversation: mapConversation(conversation) });
  });

  app.get("/conversations/:id/messages", async (request, reply) => {
    const user = await resolveUser(request);
    const parsed = idParams.safeParse(request.params);
    if (!parsed.success) return reply.code(400).send({ error: "会话参数无效。" });
    const query = messagePageQuery.safeParse(request.query);
    if (!query.success) return reply.code(400).send({ error: "消息分页参数无效。" });
    const conversation = await prisma.conversation.findFirst({ where: { id: parsed.data.id, userId: user.id } });
    if (!conversation) return reply.code(404).send({ error: "会话不存在。" });
    await ensureLegacyMessageChain(conversation.id);

    let cursor: { id: string; createdAt: Date } | null = null;
    if (query.data.before) {
      cursor = await prisma.message.findFirst({
        where: { id: query.data.before, conversationId: conversation.id },
        select: { id: true, createdAt: true }
      });
      if (!cursor) return reply.code(400).send({ error: "消息游标无效。" });
    }

    const rows = await prisma.message.findMany({
      where: {
        conversationId: conversation.id,
        ...(cursor
          ? {
              OR: [{ createdAt: { lt: cursor.createdAt } }, { createdAt: cursor.createdAt, id: { lt: cursor.id } }]
            }
          : {})
      },
      include: { attachments: true },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: query.data.limit + 1
    });
    const hasMore = rows.length > query.data.limit;
    const messages = rows.slice(0, query.data.limit).reverse();
    return {
      messages: messages.map(mapMessage),
      hasMore,
      nextCursor: hasMore ? (messages[0]?.id ?? null) : null
    };
  });

  app.patch("/conversations/:id", async (request, reply) => {
    const user = await resolveUser(request);
    const params = idParams.safeParse(request.params);
    const body = updateConversationSchema.safeParse(request.body);
    if (!params.success || !body.success) return reply.code(400).send({ error: "会话更新参数无效。" });
    if (body.data.groupId && !(await ownsGroup(user.id, body.data.groupId))) {
      return reply.code(400).send({ error: "会话分组不存在。" });
    }
    if (body.data.knowledgeBaseId && !(await ownsKnowledgeBase(user.id, body.data.knowledgeBaseId))) {
      return reply.code(400).send({ error: "知识库不存在。" });
    }
    let updateData = body.data;
    if (body.data.aiProvider !== undefined || body.data.aiModel !== undefined) {
      if (!body.data.aiProvider || !body.data.aiModel) {
        return reply.code(400).send({ error: "请同时选择模型供应商和模型。" });
      }
      try {
        const selection = resolveAiSelection(body.data.aiProvider, body.data.aiModel);
        updateData = {
          ...body.data,
          aiProvider: selection.provider,
          aiModel: selection.model
        };
      } catch (error) {
        if (error instanceof AiSelectionError) {
          return reply.code(400).send({ error: error.message });
        }
        throw error;
      }
    }
    const updated = await prisma.conversation.updateMany({
      where: { id: params.data.id, userId: user.id },
      data: updateData
    });
    if (!updated.count) return reply.code(404).send({ error: "会话不存在。" });
    const conversation = await prisma.conversation.findUniqueOrThrow({ where: { id: params.data.id } });
    return { conversation: mapConversation(conversation) };
  });

  app.delete("/conversations/:id", async (request, reply) => {
    const user = await resolveUser(request);
    const parsed = idParams.safeParse(request.params);
    if (!parsed.success) return reply.code(400).send({ error: "会话参数无效。" });
    const deleted = await prisma.conversation.deleteMany({ where: { id: parsed.data.id, userId: user.id } });
    if (!deleted.count) return reply.code(404).send({ error: "会话不存在。" });
    return reply.code(204).send();
  });

  app.post("/chat/stream", { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (request, reply) => {
    const user = await resolveUser(request);
    const parsed = chatStreamRequestSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });

    await assertWeeklyTokenQuota(user.id);

    const conversation = await getOrCreateConversation(user.id, parsed.data.conversationId, parsed.data.message);
    if (!conversation) return reply.code(404).send({ error: "会话不存在。" });

    let modelConfig: AiModelConfig;
    try {
      modelConfig = resolveAiSelection(
        parsed.data.provider ?? conversation.aiProvider,
        parsed.data.model ?? conversation.aiModel
      );
    } catch (error) {
      if (error instanceof AiSelectionError) {
        return reply.code(400).send({ error: error.message });
      }
      throw error;
    }

    const knowledgeBaseId =
      parsed.data.knowledgeBaseId === undefined ? conversation.knowledgeBaseId : parsed.data.knowledgeBaseId;
    if (knowledgeBaseId && !(await ownsKnowledgeBase(user.id, knowledgeBaseId))) {
      return reply.code(400).send({ error: "知识库不存在。" });
    }

    const conversationData: {
      aiProvider?: string;
      aiModel?: string;
      knowledgeBaseId?: string | null;
    } = {};
    if (conversation.aiProvider !== modelConfig.provider || conversation.aiModel !== modelConfig.model) {
      conversationData.aiProvider = modelConfig.provider;
      conversationData.aiModel = modelConfig.model;
    }
    if (conversation.knowledgeBaseId !== knowledgeBaseId) {
      conversationData.knowledgeBaseId = knowledgeBaseId;
    }

    let activeConversation = conversation;
    if (Object.keys(conversationData).length) {
      activeConversation = await prisma.conversation.update({
        where: { id: conversation.id },
        data: conversationData
      });
    }

    reply.hijack();
    reply.raw.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
      "Access-Control-Allow-Origin": resolveCorsOrigin(request.headers.origin),
      "Access-Control-Allow-Credentials": "true",
      Vary: "Origin"
    });
    let isClosed = false;
    const controller = new AbortController();
    reply.raw.on("close", () => {
      isClosed = true;
      controller.abort();
    });
    request.raw.on("aborted", () => controller.abort());
    const heartbeat = setInterval(() => {
      if (!isClosed && !reply.raw.writableEnded) reply.raw.write(": ping\n\n");
    }, env.SSE_HEARTBEAT_MS);
    heartbeat.unref();
    const send = (event: ChatStreamEvent) => {
      if (!isClosed) reply.raw.write(`data: ${JSON.stringify(event)}\n\n`);
    };

    const aiStartedAt = Date.now();
    try {
      send({ type: "conversation", conversation: mapConversation(activeConversation) });
      const userMessage = await resolveUserMessage(request, user.id, conversation.id, parsed.data);
      if (!parsed.data.regenerateFromMessageId) send({ type: "user_message", message: mapMessage(userMessage) });
      const toolContext: ToolContext = {
        knowledgeBaseId,
        webSearchEnabled: Boolean(parsed.data.webSearch),
        webFetchEnabled: Boolean(parsed.data.webSearch)
      };
      const toolDefinitions = parsed.data.agent ? buildToolDefinitions(toolContext) : [];
      const useTools = Boolean(parsed.data.agent && toolDefinitions.length);

      let citations: KnowledgeCitation[] = [];
      let webSources: WebSource[] = [];
      if (!useTools) {
        citations = knowledgeBaseId ? await retrieveKnowledge(knowledgeBaseId, parsed.data.message, 5) : [];
        webSources = parsed.data.webSearch ? await gatherWebSources(parsed.data.message, request.log) : [];
      }

      const context = await buildContext(
        conversation.id,
        userMessage.id,
        useTools ? [] : citations,
        useTools
          ? []
          : webSources.map((source, index) => ({
              ...source,
              index: citations.length + index + 1
            }))
      );
      if (useTools) {
        context[0] = {
          ...context[0],
          content: [
            context[0].content ?? "",
            "你可以使用提供的工具获取资料或执行操作。需要时先调用工具，再基于工具结果回答；不要编造工具结果。"
          ]
            .filter(Boolean)
            .join("\n\n")
        };
      }

      const aiStartedAt = Date.now();
      let assistantContent = "";
      let reasoningContent = "";
      let usage: AiUsage | null = null;
      const toolTraces: ToolCallTrace[] = [];

      if (useTools) {
        for await (const event of streamChatWithTools(
          context,
          modelConfig,
          {
            temperature: parsed.data.temperature,
            maxTokens: parsed.data.maxTokens,
            sessionId: `ses_${activeConversation.id}`
          },
          toolDefinitions,
          (call) => executeTool(call, toolContext),
          controller.signal
        )) {
          if (event.type === "content") {
            assistantContent += event.delta;
            send({ type: "message_delta", delta: event.delta });
          } else if (event.type === "reasoning") {
            reasoningContent += event.delta;
            send({ type: "reasoning_delta", delta: event.delta });
          } else if (event.type === "usage") {
            usage = event.usage;
          } else if (event.type === "tool_status") {
            send({
              type: "tool_status",
              name: event.name,
              label: event.label,
              status: event.status
            });
          } else if (event.type === "tool_result") {
            toolTraces.push(event.trace);
            if (event.result.citations?.length) {
              citations.push(...event.result.citations);
            }
            if (event.result.webCitations?.length) {
              webSources.push(
                ...event.result.webCitations.map((citation) => ({
                  ...citation,
                  content: citation.snippet
                }))
              );
            }
          }
        }
      } else {
        for await (const chunk of streamAiResponse(
          context,
          modelConfig,
          {
            temperature: parsed.data.temperature,
            maxTokens: parsed.data.maxTokens,
            sessionId: `ses_${activeConversation.id}`
          },
          controller.signal
        )) {
          if (chunk.type === "content") {
            assistantContent += chunk.delta;
            send({ type: "message_delta", delta: chunk.delta });
          } else if (chunk.type === "reasoning") {
            reasoningContent += chunk.delta;
            send({ type: "reasoning_delta", delta: chunk.delta });
          } else if (chunk.type === "usage") {
            usage = chunk.usage;
          }
        }
      }

      citations = dedupeKnowledgeCitations(citations);
      const webCitations = dedupeWebCitations(
        webSources.map((source) => ({
          index: source.index,
          title: source.title,
          url: source.url,
          snippet: source.snippet
        })),
        citations.length
      );

      if (!assistantContent.trim()) throw new Error("AI provider returned an empty response");
      const variantIndex = await prisma.message.count({
        where: { parentMessageId: userMessage.id, role: "ASSISTANT" }
      });
      const assistantMessage = await prisma.message.create({
        data: {
          conversationId: conversation.id,
          role: "ASSISTANT",
          content: assistantContent,
          reasoningContent: reasoningContent || null,
          aiProvider: modelConfig.provider,
          aiModel: modelConfig.model,
          promptTokens: usage?.promptTokens ?? null,
          completionTokens: usage?.completionTokens ?? null,
          totalTokens: usage?.totalTokens ?? null,
          citations: citations.length ? (citations as unknown as Prisma.InputJsonValue) : undefined,
          webCitations: webCitations.length ? (webCitations as unknown as Prisma.InputJsonValue) : undefined,
          toolCalls: toolTraces.length ? (toolTraces as unknown as Prisma.InputJsonValue) : undefined,
          parentMessageId: userMessage.id,
          variantIndex
        },
        include: { attachments: true }
      });
      await prisma.conversation.update({ where: { id: conversation.id }, data: { updatedAt: new Date() } });
      recordAiUsage({
        provider: modelConfig.provider,
        model: modelConfig.model,
        status: "success",
        durationMs: Date.now() - aiStartedAt,
        promptTokens: usage?.promptTokens,
        completionTokens: usage?.completionTokens,
        totalTokens: usage?.totalTokens
      });
      send({ type: "message_done", message: mapMessage(assistantMessage) });
    } catch (error) {
      request.log.error(error);
      captureException(error, {
        requestId: request.id,
        route: "/api/chat/stream",
        provider: modelConfig.provider,
        model: modelConfig.model
      });
      recordAiUsage({
        provider: modelConfig.provider,
        model: modelConfig.model,
        status: "error",
        durationMs: Date.now() - aiStartedAt
      });
      send({ type: "error", message: "聊天服务暂时不可用，请稍后重试。" });
    } finally {
      clearInterval(heartbeat);
      if (!reply.raw.destroyed && !reply.raw.writableEnded) reply.raw.end();
    }
  });
}

async function resolveUserMessage(
  request: FastifyRequest,
  userId: string,
  conversationId: string,
  data: z.infer<typeof chatStreamRequestSchema>
) {
  if (data.regenerateFromMessageId) {
    const target = await prisma.message.findFirst({
      where: { id: data.regenerateFromMessageId, conversationId, role: "USER" },
      include: { attachments: true }
    });
    if (!target) throw new Error("Regeneration target not found");
    return target;
  }
  let parentMessageId = data.parentMessageId;
  if (data.replaceFromMessageId) {
    const replaced = await prisma.message.findFirst({
      where: { id: data.replaceFromMessageId, conversationId, role: "USER" }
    });
    if (!replaced) throw new Error("Edit target not found");
    parentMessageId = replaced.parentMessageId ?? undefined;
  }
  if (parentMessageId) {
    const parent = await prisma.message.findFirst({ where: { id: parentMessageId, conversationId } });
    if (!parent) throw new Error("Parent message not found");
  }
  const siblingCount = await prisma.message.count({
    where: { conversationId, parentMessageId: parentMessageId ?? null, role: "USER" }
  });
  const message = await prisma.message.create({
    data: {
      conversationId,
      role: "USER",
      content: data.message,
      parentMessageId: parentMessageId ?? null,
      variantIndex: siblingCount
    },
    include: { attachments: true }
  });
  if (data.attachmentIds?.length) {
    const updated = await prisma.attachment.updateMany({
      where: { id: { in: data.attachmentIds }, userId, messageId: null },
      data: { messageId: message.id }
    });
    if (updated.count !== data.attachmentIds.length) throw new Error("One or more attachments are invalid");
    return prisma.message.findUniqueOrThrow({ where: { id: message.id }, include: { attachments: true } });
  }
  return message;
}

async function buildContext(
  conversationId: string,
  leafId: string,
  citations: KnowledgeCitation[] = [],
  webSources: WebSource[] = []
): Promise<AiChatMessage[]> {
  const contextLimit = 24;
  const leaf = await prisma.message.findFirst({
    where: { id: leafId, conversationId },
    select: { id: true, parentMessageId: true, createdAt: true }
  });
  if (!leaf) return [];

  let selected: Array<Message & { attachments: Attachment[] }> = [];

  if (leaf.parentMessageId) {
    const chain = await prisma.$queryRaw<Array<{ id: string }>>`
      WITH RECURSIVE message_chain AS (
        SELECT id, parentMessageId, 0 AS depth
        FROM \`Message\`
        WHERE id = ${leafId} AND conversationId = ${conversationId}
        UNION ALL
        SELECT m.id, m.parentMessageId, message_chain.depth + 1
        FROM \`Message\` m
        JOIN message_chain ON m.id = message_chain.parentMessageId
        WHERE message_chain.depth < ${contextLimit - 1}
      )
      SELECT id FROM message_chain ORDER BY depth ASC
    `;
    const ids = chain.map((item) => item.id);
    const rows = await prisma.message.findMany({
      where: { id: { in: ids }, conversationId },
      include: { attachments: true }
    });
    const byId = new Map(rows.map((message) => [message.id, message]));
    selected = ids.flatMap((id) => {
      const message = byId.get(id);
      return message ? [message] : [];
    });
  }

  if (selected.length <= 1) {
    const older = await prisma.message.findMany({
      where: {
        conversationId,
        OR: [{ createdAt: { lt: leaf.createdAt } }, { createdAt: leaf.createdAt, id: { lt: leaf.id } }]
      },
      include: { attachments: true },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: contextLimit - 1
    });
    const latest = await prisma.message.findUnique({
      where: { id: leaf.id },
      include: { attachments: true }
    });
    const hasLeaf = selected.some((message) => message.id === leaf.id);
    selected = [...older.reverse(), ...(hasLeaf ? selected : latest ? [latest] : [])];
  }
  const knowledgeBlock = citations.length
    ? [
        "你可以参考以下知识库资料回答问题：",
        ...citations.map((citation) => `[${citation.index}] 《${citation.documentName}》\n${citation.snippet}`),
        "请优先依据这些资料回答；如果资料不足，请明确说明。引用资料时使用 [1]、[2] 这样的编号。"
      ].join("\n\n")
    : "";

  const webBlock = webSources.length
    ? [
        "以下是联网获取的资料：",
        ...webSources.map(
          (source) => `[${source.index}] ${source.title}\n${source.url}\n${source.content.slice(0, 1_200)}`
        ),
        "请结合这些资料回答，并使用对应编号引用来源；如果资料不足，请明确说明。"
      ].join("\n\n")
    : "";

  const context: AiChatMessage[] = [
    {
      role: "system",
      content: [
        "你是 CAI，一个直接、清晰、可靠的中文 AI 助手。回答应贴近用户问题，必要时主动说明假设。",
        knowledgeBlock,
        webBlock
      ]
        .filter(Boolean)
        .join("\n\n")
    }
  ];
  const allowedImageIds = new Set<string>();
  for (const message of [...selected].reverse()) {
    for (const file of message.attachments) {
      if (allowedImageIds.size >= MAX_CONTEXT_IMAGES) break;
      if (file.mimeType.startsWith("image/")) allowedImageIds.add(file.id);
    }
    if (allowedImageIds.size >= MAX_CONTEXT_IMAGES) break;
  }

  for (const message of selected.slice(-24)) {
    context.push({
      role: mapRole(message.role),
      content: await buildMessageContent(message, allowedImageIds)
    });
  }

  return context;
}

async function buildMessageContent(
  message: MessageWithAttachments,
  allowedImageIds: Set<string>
): Promise<AiChatMessage["content"]> {
  if (message.role !== "USER" || !message.attachments.length) {
    return message.content;
  }

  const documents = message.attachments.filter((file) => !file.mimeType.startsWith("image/"));
  const images = message.attachments.filter((file) => file.mimeType.startsWith("image/"));
  const textSections = [message.content];

  if (documents.length) {
    textSections.push(documents.map((file) => `[附件：${file.name}]\n${file.extractedText ?? ""}`).join("\n\n"));
  }

  const text = textSections.filter(Boolean).join("\n\n");
  if (!images.length) return text;

  const parts: Array<{ type: "text"; text: string } | { type: "image_url"; image_url: { url: string } }> = [];
  if (text) parts.push({ type: "text", text });

  for (const image of images) {
    if (!allowedImageIds.has(image.id)) continue;
    if (image.size > MAX_CONTEXT_IMAGE_BYTES) continue;

    try {
      const buffer = await getStoredFile(image.storagePath);
      if (buffer.length > MAX_CONTEXT_IMAGE_BYTES) continue;
      parts.push({
        type: "image_url",
        image_url: {
          url: `data:${image.mimeType};base64,${buffer.toString("base64")}`
        }
      });
    } catch {
      // 图片文件缺失时跳过，不影响文本对话。
    }
  }

  return parts.length > 1 || (parts.length === 1 && parts[0].type === "image_url") ? parts : text;
}

async function ensureLegacyMessageChain(conversationId: string) {
  const linked = await prisma.message.findFirst({
    where: { conversationId, parentMessageId: { not: null } },
    select: { id: true }
  });
  if (linked) return;

  const messages = await prisma.message.findMany({
    where: { conversationId },
    select: { id: true, parentMessageId: true },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }]
  });
  if (messages.length < 2) return;
  await prisma.$transaction(
    messages.slice(1).map((message, index) =>
      prisma.message.update({
        where: { id: message.id },
        data: { parentMessageId: messages[index].id }
      })
    )
  );
}

async function getOrCreateConversation(userId: string, conversationId: string | undefined, message: string) {
  if (conversationId) return prisma.conversation.findFirst({ where: { id: conversationId, userId } });
  return prisma.conversation.create({ data: { userId, title: buildTitle(message) } });
}
async function ownsGroup(userId: string, groupId: string) {
  return Boolean(await prisma.conversationGroup.findFirst({ where: { id: groupId, userId }, select: { id: true } }));
}
async function ownsKnowledgeBase(userId: string, knowledgeBaseId: string) {
  return Boolean(
    await prisma.knowledgeBase.findFirst({ where: { id: knowledgeBaseId, userId }, select: { id: true } })
  );
}

function dedupeKnowledgeCitations(citations: KnowledgeCitation[]) {
  const seen = new Set<string>();
  const result: KnowledgeCitation[] = [];
  for (const citation of citations) {
    const key = `${citation.documentId}:${citation.snippet.slice(0, 120)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push({ ...citation, index: result.length + 1 });
  }
  return result;
}

function dedupeWebCitations(citations: WebCitation[], offset: number) {
  const seen = new Set<string>();
  const result: WebCitation[] = [];
  for (const citation of citations) {
    if (seen.has(citation.url)) continue;
    seen.add(citation.url);
    result.push({ ...citation, index: offset + result.length + 1 });
  }
  return result;
}
function buildTitle(message: string) {
  const normalized = message.replace(/\s+/g, " ").trim();
  return normalized.length <= 24 ? normalized || "新的对话" : `${normalized.slice(0, 24)}...`;
}
function buildSearchSnippet(content: string | undefined, keyword: string) {
  if (!content) return undefined;
  const text = content.replace(/\s+/g, " ").trim();
  if (!text) return undefined;
  const index = text.toLocaleLowerCase().indexOf(keyword.toLocaleLowerCase());
  if (index < 0) return text.length > 100 ? `${text.slice(0, 100)}…` : text;
  const start = Math.max(0, index - 36);
  const end = Math.min(text.length, index + keyword.length + 56);
  return `${start > 0 ? "…" : ""}${text.slice(start, end)}${end < text.length ? "…" : ""}`;
}
function hashShareToken(token: string) {
  return createHash("sha256").update(token).digest("hex");
}
function buildSharedMessagePath<
  T extends { id: string; parentMessageId: string | null; variantIndex: number; createdAt: Date }
>(messages: T[]): T[] {
  if (!messages.length) return [];
  if (!messages.some((message) => message.parentMessageId)) return messages;
  const byId = new Map(messages.map((message) => [message.id, message]));
  const children = new Map<string, T[]>();
  for (const message of messages) {
    const key = message.parentMessageId ?? "__root__";
    const group = children.get(key) ?? [];
    group.push(message);
    children.set(key, group);
  }
  for (const group of children.values()) {
    group.sort(
      (left, right) => left.variantIndex - right.variantIndex || left.createdAt.getTime() - right.createdAt.getTime()
    );
  }
  const roots = messages.filter((message) => !message.parentMessageId || !byId.has(message.parentMessageId));
  if (!roots.length) return messages;
  const buildPath = (root: T) => {
    const path: T[] = [];
    const seen = new Set<string>();
    let current: T | undefined = root;
    while (current) {
      if (seen.has(current.id)) break;
      seen.add(current.id);
      path.push(current);
      const options = children.get(current.id);
      current = options?.at(-1);
    }
    return path;
  };
  return roots.map(buildPath).reduce((best, path) => {
    if (!best.length) return path;
    if (!path.length) return best;
    return path[path.length - 1]!.createdAt.getTime() >= best[best.length - 1]!.createdAt.getTime() ? path : best;
  }, [] as T[]);
}
type MessageWithAttachments = Message & { attachments: Attachment[] };
function mapConversation(conversation: Conversation): ConversationSummary {
  return {
    id: conversation.id,
    title: conversation.title,
    isFavorite: conversation.isFavorite,
    isArchived: conversation.isArchived,
    groupId: conversation.groupId,
    aiProvider: conversation.aiProvider,
    aiModel: conversation.aiModel,
    knowledgeBaseId: conversation.knowledgeBaseId,
    createdAt: conversation.createdAt.toISOString(),
    updatedAt: conversation.updatedAt.toISOString()
  };
}
function mapMessage(message: MessageWithAttachments): ChatMessage {
  return {
    id: message.id,
    conversationId: message.conversationId,
    role: mapRole(message.role),
    content: message.content,
    reasoningContent: message.reasoningContent ?? "",
    aiProvider: message.aiProvider,
    aiModel: message.aiModel,
    promptTokens: message.promptTokens,
    completionTokens: message.completionTokens,
    totalTokens: message.totalTokens,
    citations: Array.isArray(message.citations) ? (message.citations as unknown as KnowledgeCitation[]) : [],
    webCitations: Array.isArray(message.webCitations) ? (message.webCitations as unknown as WebCitation[]) : [],
    toolCalls: Array.isArray(message.toolCalls) ? (message.toolCalls as unknown as ToolCallTrace[]) : [],
    parentMessageId: message.parentMessageId,
    variantIndex: message.variantIndex,
    attachments: message.attachments.map((file) => ({
      id: file.id,
      name: file.name,
      mimeType: file.mimeType,
      size: file.size,
      status: file.status as "PROCESSING" | "READY" | "FAILED",
      createdAt: file.createdAt.toISOString()
    })),
    createdAt: message.createdAt.toISOString()
  };
}
function mapRole(role: MessageRole): ChatRole {
  return role === "SYSTEM" ? "system" : role === "USER" ? "user" : "assistant";
}
function resolveCorsOrigin(origin: string | undefined) {
  return origin && allowedOrigins.includes(origin) ? origin : (allowedOrigins[0] ?? "*");
}
