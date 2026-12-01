import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import { buildApp } from "../src/app.js";
import { prisma } from "../src/lib/prisma.js";
import { streamAiResponse } from "../src/modules/ai/ai.service.js";
import { cosineSimilarity, getEmbeddingConfig } from "../src/modules/knowledge/embedding.js";
import { validateFileSignature } from "../src/lib/file-text.js";

let app: Awaited<ReturnType<typeof buildApp>>;

before(async () => {
  app = await buildApp();
});

after(async () => {
  await app.close();
  await prisma.$disconnect();
});

test("health endpoints report service and database", async () => {
  const health = await app.inject({ method: "GET", url: "/health" });
  assert.equal(health.statusCode, 200);
  assert.equal(health.json().service, "cai-api");

  const database = await app.inject({ method: "GET", url: "/health/db" });
  assert.equal(database.statusCode, 200);
  assert.equal(database.json().database, "connected");
});

test("model catalog exposes at least one usable model", async () => {
  const response = await app.inject({ method: "GET", url: "/api/ai/models" });
  assert.equal(response.statusCode, 200);
  const body = response.json() as {
    models: Array<{ provider: string; model: string; isDefault: boolean }>;
    defaultSelection: { provider: string; model: string };
  };
  assert.ok(body.models.length > 0);
  assert.ok(body.defaultSelection.provider);
  assert.ok(body.defaultSelection.model);
  assert.ok(
    body.models.some(
      (item) =>
        item.provider === body.defaultSelection.provider &&
        item.model === body.defaultSelection.model
    )
  );
});

test("conversation CRUD and invalid model validation", async () => {
  const userId = `test-conversation-${Date.now()}`;
  const headers = { "x-user-id": userId };

  try {
    const created = await app.inject({
      method: "POST",
      url: "/api/conversations",
      headers,
      payload: { title: "自动化测试会话" }
    });
    assert.equal(created.statusCode, 201);
    const conversationId = created.json().conversation.id as string;
    assert.ok(conversationId);

    const list = await app.inject({
      method: "GET",
      url: "/api/conversations",
      headers
    });
    assert.equal(list.statusCode, 200);
    assert.ok(
      (list.json().conversations as Array<{ id: string }>).some(
        (item) => item.id === conversationId
      )
    );

    const invalidModel = await app.inject({
      method: "PATCH",
      url: `/api/conversations/${conversationId}`,
      headers,
      payload: { aiProvider: "missing-provider", aiModel: "missing-model" }
    });
    assert.equal(invalidModel.statusCode, 400);

    const removed = await app.inject({
      method: "DELETE",
      url: `/api/conversations/${conversationId}`,
      headers
    });
    assert.equal(removed.statusCode, 204);
  } finally {
    await prisma.conversation.deleteMany({ where: { userId } });
    await prisma.user.deleteMany({ where: { id: userId } });
  }
});

test("register, read current user and logout", async () => {
  const email = `cai-test-${Date.now()}@example.com`;

  try {
    const registered = await app.inject({
      method: "POST",
      url: "/api/auth/register",
      payload: { email, password: "password123", name: "测试用户" }
    });
    assert.equal(registered.statusCode, 201);
    const token = registered.json().token as string;
    assert.ok(token);

    const me = await app.inject({
      method: "GET",
      url: "/api/auth/me",
      headers: { authorization: `Bearer ${token}` }
    });
    assert.equal(me.statusCode, 200);
    assert.equal(me.json().user.email, email);

    const logout = await app.inject({
      method: "DELETE",
      url: "/api/auth/session",
      headers: { authorization: `Bearer ${token}` }
    });
    assert.equal(logout.statusCode, 204);
  } finally {
    await prisma.user.deleteMany({ where: { email } });
  }
});

test("usage summary aggregates this week's tokens and models", async () => {
  const userId = `test-usage-${Date.now()}`;
  const headers = { "x-user-id": userId };

  try {
    await prisma.user.create({
      data: { id: userId, name: "用量统计测试用户" }
    });
    const conversation = await prisma.conversation.create({
      data: { userId, title: "用量统计测试" }
    });
    await prisma.message.create({
      data: {
        conversationId: conversation.id,
        role: "ASSISTANT",
        content: "usage test",
        aiProvider: "test",
        aiModel: "test-model",
        promptTokens: 10,
        completionTokens: 20,
        totalTokens: 30
      }
    });

    const response = await app.inject({
      method: "GET",
      url: "/api/usage",
      headers
    });
    assert.equal(response.statusCode, 200);
    const body = response.json() as {
      week: { assistantMessages: number; totalTokens: number };
      allTime: { messages: number };
      byModel: Array<{ provider: string; model: string; totalTokens: number }>;
      byDay: Array<{ date: string }>;
      quota: { weeklyTokenLimit: number; used: number };
    };
    assert.ok(body.week.assistantMessages >= 1);
    assert.ok(body.week.totalTokens >= 30);
    assert.ok(body.allTime.messages >= 1);
    assert.ok(
      body.byModel.some(
        (item) =>
          item.provider === "test" &&
          item.model === "test-model" &&
          item.totalTokens >= 30
      )
    );
    assert.equal(body.byDay.length, 7);
    assert.ok(body.quota.weeklyTokenLimit >= 0);
    assert.ok(body.quota.used >= 30);
  } finally {
    await prisma.conversation.deleteMany({ where: { userId } });
    await prisma.user.deleteMany({ where: { id: userId } });
  }
});

test("orphan conversations are not adopted by new guests", async () => {
  const orphan = await prisma.conversation.create({
    data: { title: "无主会话测试" }
  });
  const userId = `test-orphan-${Date.now()}`;

  try {
    const response = await app.inject({
      method: "GET",
      url: "/api/conversations",
      headers: { "x-user-id": userId }
    });
    assert.equal(response.statusCode, 200);
    assert.equal(
      (response.json().conversations as Array<{ id: string }>).some(
        (item) => item.id === orphan.id
      ),
      false
    );
  } finally {
    await prisma.conversation.deleteMany({ where: { id: orphan.id } });
    await prisma.user.deleteMany({ where: { id: userId } });
  }
});

test("knowledge base text ingestion and retrieval", async () => {
  const userId = `test-knowledge-${Date.now()}`;
  const headers = { "x-user-id": userId };

  try {
    const created = await app.inject({
      method: "POST",
      url: "/api/knowledge-bases",
      headers,
      payload: { name: "测试知识库", description: "自动化测试" }
    });
    assert.equal(created.statusCode, 201);
    const knowledgeBaseId = created.json().knowledgeBase.id as string;

    const document = await app.inject({
      method: "POST",
      url: `/api/knowledge-bases/${knowledgeBaseId}/text`,
      headers,
      payload: {
        name: "秦朝资料",
        content:
          "秦始皇统一六国，建立了中国历史上第一个中央集权的封建王朝。秦朝推行郡县制，统一文字、货币和度量衡。"
      }
    });
    assert.equal(document.statusCode, 201);
    assert.ok(document.json().document.chunkCount > 0);

    const search = await app.inject({
      method: "POST",
      url: `/api/knowledge-bases/${knowledgeBaseId}/search`,
      headers,
      payload: { query: "秦始皇 统一六国", limit: 3 }
    });
    assert.equal(search.statusCode, 200);
    const citations = search.json().citations as Array<{
      documentName: string;
      snippet: string;
      score: number;
    }>;
    assert.ok(citations.length > 0);
    assert.equal(citations[0].documentName, "秦朝资料");
    assert.ok(citations[0].score > 0);

    const detail = await app.inject({
      method: "GET",
      url: `/api/knowledge-bases/${knowledgeBaseId}`,
      headers
    });
    assert.equal(detail.statusCode, 200);
    assert.equal(detail.json().knowledgeBase.documents.length, 1);

    const removed = await app.inject({
      method: "DELETE",
      url: `/api/knowledge-bases/${knowledgeBaseId}`,
      headers
    });
    assert.equal(removed.statusCode, 204);
  } finally {
    await prisma.knowledgeBase.deleteMany({ where: { userId } });
    await prisma.user.deleteMany({ where: { id: userId } });
  }
});

test("mock response includes reasoning, content and usage", async () => {
  const chunks = [];
  for await (const chunk of streamAiResponse(
    [{ role: "user", content: "你好" }],
    {
      provider: "mock",
      providerLabel: "本地模拟",
      model: "mock",
      label: "本地模拟",
      baseUrl: "",
      apiKey: "",
      kind: "mock"
    }
  )) {
    chunks.push(chunk);
  }

  assert.ok(chunks.some((chunk) => chunk.type === "reasoning"));
  assert.ok(chunks.some((chunk) => chunk.type === "content"));
  const usage = chunks.find((chunk) => chunk.type === "usage");
  assert.ok(usage && usage.type === "usage" && usage.usage.totalTokens! > 0);
});

test("embedding helpers fall back to keyword search in test mode", () => {
  assert.equal(getEmbeddingConfig(), null);
  assert.equal(cosineSimilarity([1, 0], [1, 0]), 1);
  assert.equal(cosineSimilarity([1, 0], [0, 1]), 0);
  assert.equal(cosineSimilarity([1], [1, 2]), 0);
});

test("upload signature validation rejects fake and invalid files", () => {
  assert.equal(validateFileSignature(Buffer.from("%PDF-1.7\n"), ".pdf"), null);
  assert.ok(validateFileSignature(Buffer.from("not a pdf"), ".pdf"));

  assert.equal(
    validateFileSignature(Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00]), ".docx"),
    null
  );
  assert.ok(validateFileSignature(Buffer.from("plain text"), ".xlsx"));

  assert.equal(validateFileSignature(Buffer.from("hello world"), ".txt"), null);
  assert.ok(validateFileSignature(Buffer.from([0x00, 0x01, 0x02]), ".txt"));

  assert.equal(validateFileSignature(Buffer.from('{"ok":true}'), ".json"), null);
  assert.ok(validateFileSignature(Buffer.from("{broken}"), ".json"));
});
