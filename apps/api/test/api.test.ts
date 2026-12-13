import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { unlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";
import { buildApp } from "../src/app.js";
import { prisma } from "../src/lib/prisma.js";
import { streamAiResponse } from "../src/modules/ai/ai.service.js";
import { cosineSimilarity, getEmbeddingConfig } from "../src/modules/knowledge/embedding.js";
import {
  assertPublicUrl,
  extractReadableText,
  extractTitle,
  extractUrls,
  isPrivateIp
} from "../src/modules/web/web-search.js";
import { validateFileSignature } from "../src/lib/file-text.js";
import { enqueueEmail } from "../src/lib/jobs.js";
import { deleteStoredFile, putStoredFile } from "../src/lib/object-storage.js";
import { isStorageQuotaExceeded } from "../src/lib/storage.js";
import { buildToolDefinitions, executeTool } from "../src/modules/tools/tools.js";
import { isQuotaExceeded } from "../src/modules/usage/quota.js";

let app: Awaited<ReturnType<typeof buildApp>>;

type TestCookie = { name: string; value: string };
function cookieValue(response: { cookies?: TestCookie[] }, name: string) {
  return (response.cookies ?? []).find((cookie) => cookie.name === name)?.value ?? "";
}
async function csrfPair() {
  const response = await app.inject({ method: "GET", url: "/api/auth/csrf" });
  return {
    token: response.json().csrfToken as string,
    cookie: cookieValue(response, "cai_csrf")
  };
}
function authHeaders(session: string, csrf: { token: string; cookie: string }) {
  return {
    cookie: `cai_session=${session}; cai_csrf=${csrf.cookie}`,
    "x-csrf-token": csrf.token
  };
}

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

  const live = await app.inject({ method: "GET", url: "/health/live" });
  assert.equal(live.statusCode, 200);
  assert.equal(live.json().ok, true);

  const ready = await app.inject({ method: "GET", url: "/health/ready" });
  assert.equal(ready.statusCode, 200);
  assert.equal(ready.json().checks.database, "connected");
  assert.equal(ready.json().checks.redis, "not_configured");

  const database = await app.inject({ method: "GET", url: "/health/db" });
  assert.equal(database.statusCode, 200);
  assert.equal(database.json().database, "connected");
});

test("request ids are propagated and metrics are exposed", async () => {
  const requestId = "test-request-12345678";
  const response = await app.inject({
    method: "GET",
    url: "/health",
    headers: { "x-request-id": requestId }
  });
  assert.equal(response.statusCode, 200);
  assert.equal(response.headers["x-request-id"], requestId);

  const metrics = await app.inject({ method: "GET", url: "/metrics" });
  assert.equal(metrics.statusCode, 200);
  assert.ok(String(metrics.headers["content-type"]).includes("text/plain"));
  assert.ok(metrics.body.includes("cai_http_requests_total"));
  assert.ok(metrics.body.includes("cai_http_request_duration_seconds"));
  assert.ok(metrics.body.includes("cai_ai_requests_total"));
});

test("quota helper enforces weekly token limits", () => {
  assert.equal(isQuotaExceeded(999, 1000), false);
  assert.equal(isQuotaExceeded(1000, 1000), true);
  assert.equal(isQuotaExceeded(1200, 1000), true);
  assert.equal(isQuotaExceeded(1200, 0), false);
});

test("email jobs fall back to inline delivery without Redis", async () => {
  const result = await enqueueEmail({
    kind: "verify",
    email: "queue-test@example.com",
    name: null,
    token: "x".repeat(32)
  });
  assert.equal(result, "inline");
});

test("storage quota helper enforces account limits", () => {
  assert.equal(isStorageQuotaExceeded(0, 1024, 0), false);
  assert.equal(isStorageQuotaExceeded(1024 * 1024 - 1, 1, 1), false);
  assert.equal(isStorageQuotaExceeded(1024 * 1024, 1, 1), true);
  assert.equal(isStorageQuotaExceeded(2 * 1024 * 1024, 0, 1), true);
});

test("local object storage writes and deletes files", async () => {
  const storagePath = await putStoredFile(
    Buffer.from("storage-test", "utf8"),
    ".txt",
    "attachments",
    "text/plain"
  );
  try {
    assert.equal(storagePath.startsWith("s3://"), false);
    assert.equal(existsSync(storagePath), true);
  } finally {
    await deleteStoredFile(storagePath);
  }
  assert.equal(existsSync(storagePath), false);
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

    await prisma.message.create({
      data: {
        conversationId,
        role: "USER",
        content: "这里包含独特检索词 pinecone-alpha"
      }
    });
    const messageSearch = await app.inject({
      method: "GET",
      url: "/api/conversations?q=pinecone-alpha",
      headers
    });
    assert.equal(messageSearch.statusCode, 200);
    assert.ok(
      (messageSearch.json().conversations as Array<{ id: string }>).some(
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

test("conversation pagination returns offsets, filters and group counts", async () => {
  const userId = `test-conversation-page-${Date.now()}`;
  const headers = { "x-user-id": userId };
  const base = Date.now();

  try {
    await prisma.user.create({ data: { id: userId, name: "会话分页测试" } });
    const group = await prisma.conversationGroup.create({ data: { userId, name: "分页分组" } });
    const conversations = [
      { title: "最早会话", isFavorite: false, isArchived: false, groupId: null },
      { title: "中间会话", isFavorite: false, isArchived: false, groupId: group.id },
      { title: "收藏会话", isFavorite: true, isArchived: false, groupId: group.id },
      { title: "归档会话", isFavorite: false, isArchived: true, groupId: group.id }
    ];
    for (const [index, item] of conversations.entries()) {
      await prisma.conversation.create({
        data: { userId, ...item, updatedAt: new Date(base + index * 1_000) }
      });
    }

    const first = await app.inject({
      method: "GET",
      url: "/api/conversations?limit=2",
      headers
    });
    assert.equal(first.statusCode, 200);
    assert.deepEqual(
      first.json().conversations.map((item: { title: string }) => item.title),
      ["收藏会话", "中间会话"]
    );
    assert.equal(first.json().hasMore, true);
    assert.equal(first.json().nextOffset, 2);
    assert.equal(first.json().total, 3);
    assert.equal(first.json().searched, false);
    assert.equal(first.json().groupCounts[group.id], 3);
    assert.equal(first.json().ungroupedCount, 1);

    const second = await app.inject({
      method: "GET",
      url: "/api/conversations?limit=2&offset=2",
      headers
    });
    assert.equal(second.statusCode, 200);
    assert.deepEqual(
      second.json().conversations.map((item: { title: string }) => item.title),
      ["最早会话"]
    );
    assert.equal(second.json().hasMore, false);
    assert.equal(second.json().nextOffset, null);
    assert.equal(second.json().total, 3);

    const favorites = await app.inject({
      method: "GET",
      url: "/api/conversations?filter=favorites",
      headers
    });
    assert.deepEqual(
      favorites.json().conversations.map((item: { title: string }) => item.title),
      ["收藏会话"]
    );
    assert.equal(favorites.json().total, 1);

    const archived = await app.inject({
      method: "GET",
      url: "/api/conversations?filter=archived",
      headers
    });
    assert.deepEqual(
      archived.json().conversations.map((item: { title: string }) => item.title),
      ["归档会话"]
    );
    assert.equal(archived.json().total, 1);

    const grouped = await app.inject({
      method: "GET",
      url: `/api/conversations?groupId=${group.id}`,
      headers
    });
    assert.deepEqual(
      grouped.json().conversations.map((item: { title: string }) => item.title),
      ["收藏会话", "中间会话"]
    );
    assert.equal(grouped.json().total, 2);

    const invalid = await app.inject({
      method: "GET",
      url: "/api/conversations?limit=500",
      headers
    });
    assert.equal(invalid.statusCode, 400);

    const invalidFilter = await app.inject({
      method: "GET",
      url: "/api/conversations?filter=unknown",
      headers
    });
    assert.equal(invalidFilter.statusCode, 400);
  } finally {
    await prisma.conversation.deleteMany({ where: { userId } });
    await prisma.conversationGroup.deleteMany({ where: { userId } });
    await prisma.user.deleteMany({ where: { id: userId } });
  }
});

test("bulk conversation updates and deletion are user scoped", async () => {
  const userId = `test-bulk-${Date.now()}`;
  const otherUserId = `test-bulk-other-${Date.now()}`;
  const headers = { "x-user-id": userId };

  try {
    await prisma.user.create({ data: { id: userId, name: "批量操作测试" } });
    await prisma.user.create({ data: { id: otherUserId, name: "其他用户" } });
    const group = await prisma.conversationGroup.create({ data: { userId, name: "批量分组" } });
    const [first, second, third] = await Promise.all([
      prisma.conversation.create({ data: { userId, title: "批量 A" } }),
      prisma.conversation.create({ data: { userId, title: "批量 B" } }),
      prisma.conversation.create({ data: { userId, title: "批量 C" } })
    ]);
    const other = await prisma.conversation.create({ data: { userId: otherUserId, title: "其他用户会话" } });

    const favorite = await app.inject({
      method: "PATCH",
      url: "/api/conversations/bulk",
      headers,
      payload: { ids: [first.id, second.id], isFavorite: true }
    });
    assert.equal(favorite.statusCode, 200);
    assert.equal(favorite.json().updated, 2);

    const favorites = await app.inject({
      method: "GET",
      url: "/api/conversations?filter=favorites",
      headers
    });
    assert.deepEqual(
      favorites.json().conversations.map((item: { title: string }) => item.title).sort(),
      ["批量 A", "批量 B"]
    );

    const moved = await app.inject({
      method: "PATCH",
      url: "/api/conversations/bulk",
      headers,
      payload: { ids: [first.id], groupId: group.id }
    });
    assert.equal(moved.statusCode, 200);
    const grouped = await app.inject({
      method: "GET",
      url: `/api/conversations?groupId=${group.id}`,
      headers
    });
    assert.deepEqual(grouped.json().conversations.map((item: { title: string }) => item.title), ["批量 A"]);

    const archived = await app.inject({
      method: "PATCH",
      url: "/api/conversations/bulk",
      headers,
      payload: { ids: [first.id], isArchived: true }
    });
    assert.equal(archived.statusCode, 200);
    const archivedList = await app.inject({
      method: "GET",
      url: "/api/conversations?filter=archived",
      headers
    });
    assert.deepEqual(archivedList.json().conversations.map((item: { title: string }) => item.title), ["批量 A"]);

    const removed = await app.inject({
      method: "DELETE",
      url: "/api/conversations/bulk",
      headers,
      payload: { ids: [second.id] }
    });
    assert.equal(removed.statusCode, 200);
    assert.equal(removed.json().deleted, 1);

    const removedOther = await app.inject({
      method: "DELETE",
      url: "/api/conversations/bulk",
      headers,
      payload: { ids: [other.id] }
    });
    assert.equal(removedOther.statusCode, 200);
    assert.equal(removedOther.json().deleted, 0);
    assert.ok(await prisma.conversation.findUnique({ where: { id: other.id } }));

    const invalid = await app.inject({
      method: "PATCH",
      url: "/api/conversations/bulk",
      headers,
      payload: { ids: [third.id] }
    });
    assert.equal(invalid.statusCode, 400);

    const invalidGroup = await app.inject({
      method: "PATCH",
      url: "/api/conversations/bulk",
      headers,
      payload: { ids: [third.id], groupId: "missing-group" }
    });
    assert.equal(invalidGroup.statusCode, 400);
  } finally {
    await prisma.conversation.deleteMany({ where: { userId: { in: [userId, otherUserId] } } });
    await prisma.conversationGroup.deleteMany({ where: { userId } });
    await prisma.user.deleteMany({ where: { id: { in: [userId, otherUserId] } } });
  }
});

test("conversation share links are read-only, revocable and user scoped", async () => {
  const userId = `test-share-${Date.now()}`;
  const otherUserId = `test-share-other-${Date.now()}`;
  const headers = { "x-user-id": userId };

  try {
    await prisma.user.create({ data: { id: userId, name: "分享测试" } });
    await prisma.user.create({ data: { id: otherUserId, name: "其他用户" } });
    const conversation = await prisma.conversation.create({ data: { userId, title: "分享测试会话" } });
    const root = await prisma.message.create({
      data: { conversationId: conversation.id, role: "USER", content: "分享问题" }
    });
    await prisma.message.create({
      data: {
        conversationId: conversation.id,
        role: "ASSISTANT",
        content: "旧分支回答",
        parentMessageId: root.id,
        variantIndex: 0,
        createdAt: new Date(Date.now() + 1_000)
      }
    });
    await prisma.message.create({
      data: {
        conversationId: conversation.id,
        role: "ASSISTANT",
        content: "最新分支回答",
        parentMessageId: root.id,
        variantIndex: 1,
        createdAt: new Date(Date.now() + 2_000)
      }
    });

    const created = await app.inject({
      method: "POST",
      url: `/api/conversations/${conversation.id}/share`,
      headers,
      payload: { expiresInDays: 7 }
    });
    assert.equal(created.statusCode, 201);
    const token = created.json().share.token as string;
    assert.ok(token.length >= 32);
    assert.ok((created.json().share.url as string).includes(`/share/${token}`));

    const status = await app.inject({
      method: "GET",
      url: `/api/conversations/${conversation.id}/share`,
      headers
    });
    assert.equal(status.statusCode, 200);
    assert.equal(status.json().share.active, true);

    const publicView = await app.inject({
      method: "GET",
      url: `/api/public/shares/${token}`
    });
    assert.equal(publicView.statusCode, 200);
    assert.equal(publicView.headers["cache-control"], "no-store");
    assert.equal(publicView.json().share.title, "分享测试会话");
    assert.deepEqual(
      publicView.json().messages.map((message: { content: string }) => message.content),
      ["分享问题", "最新分支回答"]
    );
    assert.equal(publicView.json().messages[0].role, "user");
    assert.equal(publicView.json().messages[1].role, "assistant");
    assert.equal("userId" in publicView.json().conversation, false);

    const otherUser = await app.inject({
      method: "POST",
      url: `/api/conversations/${conversation.id}/share`,
      headers: { "x-user-id": otherUserId }
    });
    assert.equal(otherUser.statusCode, 404);

    const revoked = await app.inject({
      method: "DELETE",
      url: `/api/conversations/${conversation.id}/share`,
      headers
    });
    assert.equal(revoked.statusCode, 204);
    const afterRevoke = await app.inject({
      method: "GET",
      url: `/api/public/shares/${token}`
    });
    assert.equal(afterRevoke.statusCode, 404);

    const statusAfterRevoke = await app.inject({
      method: "GET",
      url: `/api/conversations/${conversation.id}/share`,
      headers
    });
    assert.equal(statusAfterRevoke.json().share.active, false);

    const recreated = await app.inject({
      method: "POST",
      url: `/api/conversations/${conversation.id}/share`,
      headers,
      payload: { expiresInDays: 1 }
    });
    assert.equal(recreated.statusCode, 201);
    const expiredToken = recreated.json().share.token as string;
    const oldAfterRegenerate = await app.inject({
      method: "GET",
      url: `/api/public/shares/${token}`
    });
    assert.equal(oldAfterRegenerate.statusCode, 404);
    await prisma.conversationShare.updateMany({
      where: { conversationId: conversation.id, revokedAt: null },
      data: { expiresAt: new Date(Date.now() - 1_000) }
    });
    const expired = await app.inject({
      method: "GET",
      url: `/api/public/shares/${expiredToken}`
    });
    assert.equal(expired.statusCode, 404);

    const missing = await app.inject({
      method: "GET",
      url: "/api/public/shares/not-a-valid-share-token-value"
    });
    assert.equal(missing.statusCode, 404);
  } finally {
    await prisma.conversation.deleteMany({ where: { userId: { in: [userId, otherUserId] } } });
    await prisma.user.deleteMany({ where: { id: { in: [userId, otherUserId] } } });
  }
});

test("conversation search paginates and respects filters", async () => {
  const userId = `test-conversation-search-${Date.now()}`;
  const headers = { "x-user-id": userId };
  const base = Date.now();

  try {
    await prisma.user.create({ data: { id: userId, name: "会话搜索分页测试" } });
    const rows = [
      { title: "搜索会话 A", isArchived: false },
      { title: "搜索会话 B", isArchived: false },
      { title: "搜索会话 C", isArchived: true }
    ];
    for (const [index, row] of rows.entries()) {
      const conversation = await prisma.conversation.create({
        data: { userId, title: row.title, isArchived: row.isArchived, updatedAt: new Date(base + index * 1_000) }
      });
      await prisma.message.create({
        data: { conversationId: conversation.id, role: "USER", content: `paginate-needle 第 ${index} 条消息` }
      });
    }

    const first = await app.inject({
      method: "GET",
      url: "/api/conversations?q=paginate-needle&limit=1",
      headers
    });
    assert.equal(first.statusCode, 200);
    assert.equal(first.json().searched, true);
    assert.equal(first.json().total, 2);
    assert.equal(first.json().hasMore, true);
    assert.equal(first.json().nextOffset, 1);
    assert.deepEqual(first.json().conversations.map((item: { title: string }) => item.title), ["搜索会话 B"]);
    assert.ok(
      (first.json().conversations[0].searchSnippet as string).includes("paginate-needle")
    );

    const second = await app.inject({
      method: "GET",
      url: "/api/conversations?q=paginate-needle&limit=1&offset=1",
      headers
    });
    assert.equal(second.statusCode, 200);
    assert.equal(second.json().hasMore, false);
    assert.equal(second.json().nextOffset, null);
    assert.deepEqual(second.json().conversations.map((item: { title: string }) => item.title), ["搜索会话 A"]);

    const archived = await app.inject({
      method: "GET",
      url: "/api/conversations?q=paginate-needle&filter=archived",
      headers
    });
    assert.equal(archived.statusCode, 200);
    assert.equal(archived.json().total, 1);
    assert.deepEqual(archived.json().conversations.map((item: { title: string }) => item.title), ["搜索会话 C"]);
  } finally {
    await prisma.conversation.deleteMany({ where: { userId } });
    await prisma.user.deleteMany({ where: { id: userId } });
  }
});

test("message pagination returns the latest page and older cursors", async () => {
  const userId = `test-messages-${Date.now()}`;
  const headers = { "x-user-id": userId };
  const base = Date.now();

  try {
    await prisma.user.create({ data: { id: userId, name: "分页测试" } });
    const conversation = await prisma.conversation.create({
      data: { userId, title: "分页测试" }
    });
    const messages: Array<{ id: string }> = [];
    for (let index = 0; index < 5; index += 1) {
      messages.push(await prisma.message.create({
        data: {
          conversationId: conversation.id,
          role: index % 2 === 0 ? "USER" : "ASSISTANT",
          content: `分页消息 ${index}`,
          parentMessageId: index === 0 ? null : messages[index - 1]!.id,
          createdAt: new Date(base + index * 1_000)
        }
      }));
    }

    const first = await app.inject({
      method: "GET",
      url: `/api/conversations/${conversation.id}/messages?limit=2`,
      headers
    });
    assert.equal(first.statusCode, 200);
    assert.deepEqual(first.json().messages.map((message: { content: string }) => message.content), [
      "分页消息 3",
      "分页消息 4"
    ]);
    assert.equal(first.json().hasMore, true);
    const cursor = first.json().nextCursor as string;
    assert.equal(cursor, messages[3]!.id);

    const second = await app.inject({
      method: "GET",
      url: `/api/conversations/${conversation.id}/messages?limit=2&before=${cursor}`,
      headers
    });
    assert.equal(second.statusCode, 200);
    assert.deepEqual(second.json().messages.map((message: { content: string }) => message.content), [
      "分页消息 1",
      "分页消息 2"
    ]);
    assert.equal(second.json().hasMore, true);

    const third = await app.inject({
      method: "GET",
      url: `/api/conversations/${conversation.id}/messages?limit=2&before=${second.json().nextCursor}`,
      headers
    });
    assert.equal(third.statusCode, 200);
    assert.deepEqual(third.json().messages.map((message: { content: string }) => message.content), [
      "分页消息 0"
    ]);
    assert.equal(third.json().hasMore, false);
  } finally {
    await prisma.conversation.deleteMany({ where: { userId } });
    await prisma.user.deleteMany({ where: { id: userId } });
  }
});

test("register uses an HttpOnly session cookie and enforces CSRF", async () => {
  const email = `cai-test-${Date.now()}@example.com`;
  const password = "Cai-Test-Pass-2026";

  try {
    const registered = await app.inject({
      method: "POST",
      url: "/api/auth/register",
      payload: { email, password, name: "测试用户", rememberMe: false }
    });
    assert.equal(registered.statusCode, 201);
    assert.equal(registered.json().token, undefined);
    assert.equal(registered.json().authenticated, true);

    const sessionCookie = cookieValue(registered, "cai_session");
    assert.ok(sessionCookie);
    const rawCookie = registered.headers["set-cookie"];
    assert.ok(String(rawCookie).includes("HttpOnly"));
    assert.ok(String(rawCookie).includes("SameSite=Lax"));

    const csrf = await csrfPair();
    assert.ok(csrf.token);
    assert.ok(csrf.cookie);

    const me = await app.inject({
      method: "GET",
      url: "/api/auth/me",
      headers: { cookie: `cai_session=${sessionCookie}; cai_csrf=${csrf.cookie}` }
    });
    assert.equal(me.statusCode, 200);
    assert.equal(me.json().user.email, email);
    assert.equal(me.json().authenticated, true);
    assert.equal(me.json().user.emailVerified, false);

    const blockedWithoutCsrf = await app.inject({
      method: "DELETE",
      url: "/api/auth/session",
      headers: { cookie: `cai_session=${sessionCookie}` }
    });
    assert.equal(blockedWithoutCsrf.statusCode, 403);

    const blockedOrigin = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      headers: { origin: "https://evil.example" },
      payload: { email, password }
    });
    assert.equal(blockedOrigin.statusCode, 403);

    const logout = await app.inject({
      method: "DELETE",
      url: "/api/auth/session",
      headers: authHeaders(sessionCookie, csrf)
    });
    assert.equal(logout.statusCode, 204);
    assert.ok(String(logout.headers["set-cookie"]).includes("cai_session=;"));

    const afterLogout = await app.inject({
      method: "GET",
      url: "/api/auth/me",
      headers: { cookie: `cai_session=${sessionCookie}` }
    });
    assert.equal(afterLogout.statusCode, 401);
  } finally {
    await prisma.authAuditLog.deleteMany({ where: { email } });
    await prisma.user.deleteMany({ where: { email } });
  }
});

test("security headers are present on responses", async () => {
  const response = await app.inject({ method: "GET", url: "/health" });
  assert.equal(response.headers["x-content-type-options"], "nosniff");
  assert.equal(response.headers["x-frame-options"], "DENY");
  assert.ok(response.headers["referrer-policy"]);
  assert.ok(response.headers["cross-origin-resource-policy"]);
});

test("github oauth start sets state and callback rejects invalid state", async () => {
  const providers = await app.inject({ method: "GET", url: "/api/auth/providers" });
  assert.equal(providers.statusCode, 200);
  assert.equal(providers.json().github, true);
  assert.equal(providers.json().google, true);

  const start = await app.inject({ method: "GET", url: "/api/auth/oauth/github/start" });
  assert.equal(start.statusCode, 302);
  const location = new URL(String(start.headers.location));
  assert.equal(location.origin, "https://github.com");
  assert.equal(location.pathname, "/login/oauth/authorize");
  assert.equal(location.searchParams.get("client_id"), "test-client");
  assert.ok(location.searchParams.get("state"));
  assert.ok(cookieValue(start, "cai_oauth_state"));

  const callback = await app.inject({
    method: "GET",
    url: "/api/auth/oauth/github/callback?code=test&state=invalid-state"
  });
  assert.equal(callback.statusCode, 302);
  const callbackLocation = new URL(String(callback.headers.location));
  assert.equal(callbackLocation.searchParams.get("oauth"), "github");
  assert.equal(callbackLocation.searchParams.get("status"), "error");
});

test("google oauth start redirects with state and rejects invalid callback", async () => {
  const start = await app.inject({ method: "GET", url: "/api/auth/oauth/google/start" });
  assert.equal(start.statusCode, 302);
  const location = new URL(String(start.headers.location));
  assert.equal(location.origin, "https://accounts.google.com");
  assert.equal(location.pathname, "/o/oauth2/v2/auth");
  assert.equal(location.searchParams.get("client_id"), "test-google-client");
  assert.equal(location.searchParams.get("scope"), "openid email profile");
  assert.ok(location.searchParams.get("state"));
  assert.ok(cookieValue(start, "cai_oauth_state"));

  const callback = await app.inject({
    method: "GET",
    url: "/api/auth/oauth/google/callback?code=test&state=invalid-state"
  });
  assert.equal(callback.statusCode, 302);
  const callbackLocation = new URL(String(callback.headers.location));
  assert.equal(callbackLocation.searchParams.get("oauth"), "google");
  assert.equal(callbackLocation.searchParams.get("status"), "error");
});

test("github account binding can be started and unlinked safely", async () => {
  const email = `cai-oauth-bind-${Date.now()}@example.com`;
  const password = "Cai-Oauth-Pass-2026";
  let userId = "";

  try {
    const registered = await app.inject({
      method: "POST",
      url: "/api/auth/register",
      payload: { email, password }
    });
    assert.equal(registered.statusCode, 201);
    userId = registered.json().user.id as string;
    const session = cookieValue(registered, "cai_session");
    const csrf = await csrfPair();

    const linkStart = await app.inject({
      method: "GET",
      url: "/api/auth/oauth/github/start?mode=link",
      headers: { cookie: `cai_session=${session}` }
    });
    assert.equal(linkStart.statusCode, 302);
    assert.equal(cookieValue(linkStart, "cai_oauth_link"), userId);

    await prisma.oAuthAccount.create({
      data: {
        userId,
        provider: "github",
        providerAccountId: `test-${Date.now()}`,
        login: "test-user",
        email
      }
    });

    const accounts = await app.inject({
      method: "GET",
      url: "/api/auth/oauth/accounts",
      headers: { cookie: `cai_session=${session}` }
    });
    assert.equal(accounts.statusCode, 200);
    assert.equal(accounts.json().accounts[0].provider, "github");

    const unlinked = await app.inject({
      method: "DELETE",
      url: "/api/auth/oauth/github",
      headers: authHeaders(session, csrf)
    });
    assert.equal(unlinked.statusCode, 204);
    assert.equal(await prisma.oAuthAccount.count({ where: { userId } }), 0);

    await prisma.oAuthAccount.create({
      data: {
        userId,
        provider: "google",
        providerAccountId: `google-${Date.now()}`,
        login: email,
        email
      }
    });
    const googleUnlinked = await app.inject({
      method: "DELETE",
      url: "/api/auth/oauth/google",
      headers: authHeaders(session, csrf)
    });
    assert.equal(googleUnlinked.statusCode, 204);

    await prisma.user.update({
      where: { id: userId },
      data: { passwordHash: null }
    });
    await prisma.oAuthAccount.create({
      data: {
        userId,
        provider: "github",
        providerAccountId: `test-${Date.now()}-blocked`,
        login: "only-oauth",
        email
      }
    });

    const blocked = await app.inject({
      method: "DELETE",
      url: "/api/auth/oauth/github",
      headers: authHeaders(session, csrf)
    });
    assert.equal(blocked.statusCode, 409);
  } finally {
    await prisma.authAuditLog.deleteMany({ where: { email } });
    await prisma.conversation.deleteMany({ where: { userId } });
    await prisma.user.deleteMany({ where: { email } });
  }
});

test("password change rotates sessions and revokes other devices", async () => {
  const email = `cai-auth-${Date.now()}@example.com`;
  const password = "Cai-Test-Pass-2026";

  try {
    const registered = await app.inject({
      method: "POST",
      url: "/api/auth/register",
      payload: { email, password, name: "认证测试", rememberMe: false }
    });
    assert.equal(registered.statusCode, 201);
    const firstSession = cookieValue(registered, "cai_session");
    const userId = registered.json().user.id as string;

    const login = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { email, password, rememberMe: true }
    });
    assert.equal(login.statusCode, 200);
    const secondSession = cookieValue(login, "cai_session");
    assert.ok(firstSession);
    assert.ok(secondSession);

    const sessions = await prisma.userSession.findMany({
      where: { userId },
      orderBy: { expiresAt: "asc" }
    });
    assert.equal(sessions.length, 2);
    const shortLifetime = sessions[0]!.expiresAt.getTime() - Date.now();
    const longLifetime = sessions[1]!.expiresAt.getTime() - Date.now();
    assert.ok(shortLifetime <= 24 * 60 * 60 * 1000);
    assert.ok(longLifetime > 25 * 24 * 60 * 60 * 1000);

    const csrf = await csrfPair();
    const wrongPassword = await app.inject({
      method: "PATCH",
      url: "/api/auth/password",
      headers: authHeaders(firstSession, csrf),
      payload: { currentPassword: "Not-The-Password-1", newPassword: "Cai-New-Pass-2026" }
    });
    assert.equal(wrongPassword.statusCode, 401);

    const changed = await app.inject({
      method: "PATCH",
      url: "/api/auth/password",
      headers: authHeaders(firstSession, csrf),
      payload: { currentPassword: password, newPassword: "Cai-New-Pass-2026" }
    });
    assert.equal(changed.statusCode, 200);
    const rotatedSession = cookieValue(changed, "cai_session");
    assert.ok(rotatedSession);

    for (const session of [firstSession, secondSession]) {
      const revoked = await app.inject({
        method: "GET",
        url: "/api/auth/me",
        headers: { cookie: `cai_session=${session}` }
      });
      assert.equal(revoked.statusCode, 401);
    }

    const active = await app.inject({
      method: "GET",
      url: "/api/auth/me",
      headers: { cookie: `cai_session=${rotatedSession}` }
    });
    assert.equal(active.statusCode, 200);
    assert.equal(active.json().user.email, email);

    const sessionList = await app.inject({
      method: "GET",
      url: "/api/auth/sessions",
      headers: { cookie: `cai_session=${rotatedSession}` }
    });
    assert.equal(sessionList.statusCode, 200);
    assert.equal((sessionList.json().sessions as unknown[]).length, 1);

    const signedOut = await app.inject({
      method: "DELETE",
      url: "/api/auth/sessions",
      headers: authHeaders(rotatedSession, csrf)
    });
    assert.equal(signedOut.statusCode, 204);

    const afterSignOut = await app.inject({
      method: "GET",
      url: "/api/auth/me",
      headers: { cookie: `cai_session=${rotatedSession}` }
    });
    assert.equal(afterSignOut.statusCode, 401);
  } finally {
    await prisma.authAuditLog.deleteMany({ where: { email } });
    await prisma.user.deleteMany({ where: { email } });
  }
});

test("oauth-only account can set a local password", async () => {
  const email = `cai-set-password-${Date.now()}@example.com`;
  const password = "Cai-Set-Pass-2026";

  try {
    const registered = await app.inject({
      method: "POST",
      url: "/api/auth/register",
      payload: { email, password: "Cai-Initial-Pass-2026" }
    });
    assert.equal(registered.statusCode, 201);
    const userId = registered.json().user.id as string;
    const session = cookieValue(registered, "cai_session");
    const csrf = await csrfPair();
    await prisma.user.update({
      where: { id: userId },
      data: { passwordHash: null }
    });

    const changed = await app.inject({
      method: "PATCH",
      url: "/api/auth/password",
      headers: authHeaders(session, csrf),
      payload: { newPassword: password }
    });
    assert.equal(changed.statusCode, 200);
    assert.equal(changed.json().user.hasPassword, true);

    const login = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { email, password }
    });
    assert.equal(login.statusCode, 200);
  } finally {
    await prisma.authAuditLog.deleteMany({ where: { email } });
    await prisma.user.deleteMany({ where: { email } });
  }
});

test("account locks after repeated failed logins", async () => {
  const email = `cai-lock-${Date.now()}@example.com`;
  const password = "Cai-Lock-Pass-2026";

  try {
    const registered = await app.inject({
      method: "POST",
      url: "/api/auth/register",
      payload: { email, password }
    });
    assert.equal(registered.statusCode, 201);
    const userId = registered.json().user.id as string;

    let lastStatus = 0;
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      const failed = await app.inject({
        method: "POST",
        url: "/api/auth/login",
        payload: { email, password: "Wrong-Password-2026" }
      });
      lastStatus = failed.statusCode;
      assert.ok([401, 429].includes(failed.statusCode));
    }
    assert.equal(lastStatus, 429);

    const locked = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { email, password }
    });
    assert.equal(locked.statusCode, 429);

    const user = await prisma.user.findUnique({ where: { id: userId } });
    assert.ok(user?.lockedUntil && user.lockedUntil.getTime() > Date.now());
  } finally {
    await prisma.authAuditLog.deleteMany({ where: { email } });
    await prisma.user.deleteMany({ where: { email } });
  }
});

test("email verification and password reset work end to end", async () => {
  const email = `cai-recovery-${Date.now()}@example.com`;
  const password = "Cai-Recovery-Pass-2026";
  const newPassword = "Cai-Reset-Pass-2026";

  try {
    const registered = await app.inject({
      method: "POST",
      url: "/api/auth/register",
      payload: { email, password }
    });
    assert.equal(registered.statusCode, 201);
    const emailToken = registered.json().devToken as string;
    const originalSession = cookieValue(registered, "cai_session");
    assert.ok(emailToken);

    const verified = await app.inject({
      method: "POST",
      url: "/api/auth/email/verify",
      payload: { token: emailToken }
    });
    assert.equal(verified.statusCode, 200);
    assert.equal(verified.json().verified, true);

    const me = await app.inject({
      method: "GET",
      url: "/api/auth/me",
      headers: { cookie: `cai_session=${originalSession}` }
    });
    assert.equal(me.statusCode, 200);
    assert.equal(me.json().user.emailVerified, true);

    const forgot = await app.inject({
      method: "POST",
      url: "/api/auth/password/forgot",
      payload: { email }
    });
    assert.equal(forgot.statusCode, 200);
    const resetToken = forgot.json().devToken as string;
    assert.ok(resetToken);

    const reset = await app.inject({
      method: "POST",
      url: "/api/auth/password/reset",
      payload: { token: resetToken, newPassword }
    });
    assert.equal(reset.statusCode, 204);

    const reused = await app.inject({
      method: "POST",
      url: "/api/auth/password/reset",
      payload: { token: resetToken, newPassword }
    });
    assert.equal(reused.statusCode, 400);

    const oldSession = await app.inject({
      method: "GET",
      url: "/api/auth/me",
      headers: { cookie: `cai_session=${originalSession}` }
    });
    assert.equal(oldSession.statusCode, 401);

    const oldLogin = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { email, password }
    });
    assert.equal(oldLogin.statusCode, 401);

    const newLogin = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { email, password: newPassword }
    });
    assert.equal(newLogin.statusCode, 200);
    const newSession = cookieValue(newLogin, "cai_session");

    const audit = await app.inject({
      method: "GET",
      url: "/api/auth/audit",
      headers: { cookie: `cai_session=${newSession}` }
    });
    assert.equal(audit.statusCode, 200);
    const events = (audit.json().logs as Array<{ event: string }>).map((entry) => entry.event);
    assert.ok(events.includes("password_reset"));
    assert.ok(events.includes("login_success"));
    assert.ok(events.includes("email_verified"));
  } finally {
    await prisma.authAuditLog.deleteMany({ where: { email } });
    await prisma.user.deleteMany({ where: { email } });
  }
});

test("account export and deletion clean up user data", async () => {
  const email = `cai-lifecycle-${Date.now()}@example.com`;
  const password = "Cai-Lifecycle-Pass-2026";
  const startedAt = new Date();
  let userId = "";
  let storagePath = "";

  try {
    const registered = await app.inject({
      method: "POST",
      url: "/api/auth/register",
      payload: { email, password }
    });
    assert.equal(registered.statusCode, 201);
    userId = registered.json().user.id as string;
    const session = cookieValue(registered, "cai_session");
    const csrf = await csrfPair();

    const conversation = await prisma.conversation.create({
      data: { userId, title: "导出测试会话" }
    });
    await prisma.message.create({
      data: {
        conversationId: conversation.id,
        role: "USER",
        content: "需要被导出的消息"
      }
    });

    storagePath = path.join(os.tmpdir(), `cai-delete-${Date.now()}.txt`);
    await writeFile(storagePath, "delete me");
    await prisma.attachment.create({
      data: {
        userId,
        name: "delete-me.txt",
        mimeType: "text/plain",
        size: 9,
        storagePath
      }
    });

    const exported = await app.inject({
      method: "GET",
      url: "/api/auth/export",
      headers: { cookie: `cai_session=${session}` }
    });
    assert.equal(exported.statusCode, 200);
    assert.ok(String(exported.headers["content-disposition"]).includes("cai-export-"));
    const payload = exported.json();
    assert.equal(payload.user.email, email);
    assert.equal(payload.conversations[0].title, "导出测试会话");
    assert.equal(payload.conversations[0].messages[0].content, "需要被导出的消息");

    const wrongPassword = await app.inject({
      method: "DELETE",
      url: "/api/auth/account",
      headers: authHeaders(session, csrf),
      payload: { password: "Wrong-Password-2026", confirmation: "DELETE" }
    });
    assert.equal(wrongPassword.statusCode, 401);

    const deleted = await app.inject({
      method: "DELETE",
      url: "/api/auth/account",
      headers: authHeaders(session, csrf),
      payload: { password, confirmation: "DELETE" }
    });
    assert.equal(deleted.statusCode, 204);

    assert.equal(await prisma.user.findUnique({ where: { id: userId } }), null);
    assert.equal(await prisma.conversation.count({ where: { userId } }), 0);
    assert.equal(existsSync(storagePath), false);

    const afterDelete = await app.inject({
      method: "GET",
      url: "/api/auth/me",
      headers: { cookie: `cai_session=${session}` }
    });
    assert.equal(afterDelete.statusCode, 401);
  } finally {
    await prisma.authAuditLog.deleteMany({ where: { email } });
    await prisma.conversation.deleteMany({ where: { userId } });
    await prisma.user.deleteMany({ where: { email } });
    await prisma.authAuditLog.deleteMany({
      where: { event: "account_deleted", email: null, createdAt: { gte: startedAt } }
    });
    if (storagePath) await unlink(storagePath).catch(() => undefined);
  }
});

test("single device session revocation keeps the current session", async () => {
  const email = `cai-devices-${Date.now()}@example.com`;
  const password = "Cai-Devices-Pass-2026";

  try {
    const registered = await app.inject({
      method: "POST",
      url: "/api/auth/register",
      payload: { email, password }
    });
    assert.equal(registered.statusCode, 201);
    const firstSession = cookieValue(registered, "cai_session");

    const secondLogin = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { email, password }
    });
    assert.equal(secondLogin.statusCode, 200);
    const secondSession = cookieValue(secondLogin, "cai_session");

    const csrf = await csrfPair();
    const list = await app.inject({
      method: "GET",
      url: "/api/auth/sessions",
      headers: { cookie: `cai_session=${firstSession}; cai_csrf=${csrf.cookie}` }
    });
    assert.equal(list.statusCode, 200);
    const sessions = list.json().sessions as Array<{ id: string; current: boolean }>;
    assert.equal(sessions.length, 2);
    const other = sessions.find((session) => !session.current);
    assert.ok(other);

    const revoked = await app.inject({
      method: "DELETE",
      url: `/api/auth/sessions/${other!.id}`,
      headers: authHeaders(firstSession, csrf)
    });
    assert.equal(revoked.statusCode, 204);

    const secondMe = await app.inject({
      method: "GET",
      url: "/api/auth/me",
      headers: { cookie: `cai_session=${secondSession}` }
    });
    assert.equal(secondMe.statusCode, 401);

    const firstMe = await app.inject({
      method: "GET",
      url: "/api/auth/me",
      headers: { cookie: `cai_session=${firstSession}` }
    });
    assert.equal(firstMe.statusCode, 200);
  } finally {
    await prisma.authAuditLog.deleteMany({ where: { email } });
    await prisma.user.deleteMany({ where: { email } });
  }
});

test("guest knowledge base merges into the account on register", async () => {
  const guestId = `test-guest-merge-${Date.now()}`;
  const email = `${guestId}@example.com`;
  const guestHeaders = { "x-user-id": guestId };

  try {
    const created = await app.inject({
      method: "POST",
      url: "/api/knowledge-bases",
      headers: guestHeaders,
      payload: { name: "访客知识库", description: "注册后应合并" }
    });
    assert.equal(created.statusCode, 201);
    const knowledgeBaseId = created.json().knowledgeBase.id as string;

    const registered = await app.inject({
      method: "POST",
      url: "/api/auth/register",
      headers: guestHeaders,
      payload: { email, password: "Cai-Merge-Pass-2026" }
    });
    assert.equal(registered.statusCode, 201);
    const session = cookieValue(registered, "cai_session");
    assert.ok(session);

    const list = await app.inject({
      method: "GET",
      url: "/api/knowledge-bases",
      headers: { cookie: `cai_session=${session}` }
    });
    assert.equal(list.statusCode, 200);
    assert.ok(
      (list.json().knowledgeBases as Array<{ id: string }>).some(
        (item) => item.id === knowledgeBaseId
      )
    );

    const detail = await app.inject({
      method: "GET",
      url: `/api/knowledge-bases/${knowledgeBaseId}`,
      headers: { cookie: `cai_session=${session}` }
    });
    assert.equal(detail.statusCode, 200);
  } finally {
    await prisma.authAuditLog.deleteMany({ where: { email } });
    await prisma.user.deleteMany({ where: { OR: [{ email }, { id: guestId }] } });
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

    const toolResult = await executeTool(
      {
        id: "knowledge-test",
        type: "function",
        function: {
          name: "knowledge_search",
          arguments: JSON.stringify({ query: "秦始皇" })
        }
      },
      { knowledgeBaseId, webSearchEnabled: false, webFetchEnabled: false }
    );
    assert.ok(toolResult.citations && toolResult.citations.length > 0);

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

test("web helpers reject private hosts and extract readable content", async () => {
  assert.equal(isPrivateIp("127.0.0.1"), true);
  assert.equal(isPrivateIp("10.0.0.1"), true);
  assert.equal(isPrivateIp("172.16.5.5"), true);
  assert.equal(isPrivateIp("192.168.1.10"), true);
  assert.equal(isPrivateIp("::1"), true);
  assert.equal(isPrivateIp("fc00::1"), true);
  assert.equal(isPrivateIp("8.8.8.8"), false);
  assert.equal(isPrivateIp("1.1.1.1"), false);

  await assert.rejects(() => assertPublicUrl("http://127.0.0.1:4000/health"));
  await assert.rejects(() => assertPublicUrl("http://localhost:4000/health"));

  const urls = extractUrls("看看 https://example.com/a?b=1。还有 https://example.com/a?b=1 和 http://example.org/x");
  assert.equal(urls.length, 2);
  assert.ok(urls.includes("https://example.com/a?b=1"));

  const html = "<html><head><title>测试 &amp; 标题</title><style>.x{}</style></head><body><h1>你好</h1><script>alert(1)</script><p>世界 &lt;3</p></body></html>";
  assert.equal(extractTitle(html), "测试 & 标题");
  const text = extractReadableText(html);
  assert.ok(text.includes("你好"));
  assert.ok(text.includes("世界 <3"));
  assert.ok(!text.includes("alert(1)"));
});

test("web status reports unconfigured search in test mode", async () => {
  const userId = `test-web-${Date.now()}`;
  const headers = { "x-user-id": userId };

  try {
    const status = await app.inject({ method: "GET", url: "/api/web/status" });
    assert.equal(status.statusCode, 200);
    assert.equal(status.json().enabled, false);
    assert.equal(status.json().provider, "none");

    const search = await app.inject({
      method: "POST",
      url: "/api/web/search",
      headers,
      payload: { query: "test" }
    });
    assert.equal(search.statusCode, 400);

    const blocked = await app.inject({
      method: "POST",
      url: "/api/web/fetch",
      headers,
      payload: { url: "http://127.0.0.1:4000/health" }
    });
    assert.equal(blocked.statusCode, 400);
  } finally {
    await prisma.user.deleteMany({ where: { id: userId } });
  }
});

test("agent tools expose safe tools and block private URLs", async () => {
  const baseTools = buildToolDefinitions({
    knowledgeBaseId: null,
    webSearchEnabled: false,
    webFetchEnabled: false
  });
  assert.ok(baseTools.some((tool) => tool.function.name === "current_time"));
  assert.ok(!baseTools.some((tool) => tool.function.name === "knowledge_search"));

  const knowledgeTools = buildToolDefinitions({
    knowledgeBaseId: "test-kb",
    webSearchEnabled: true,
    webFetchEnabled: true
  });
  assert.ok(knowledgeTools.some((tool) => tool.function.name === "knowledge_search"));
  assert.ok(knowledgeTools.some((tool) => tool.function.name === "fetch_url"));

  const now = await executeTool(
    {
      id: "time-test",
      type: "function",
      function: { name: "current_time", arguments: "{}" }
    },
    { knowledgeBaseId: null, webSearchEnabled: false, webFetchEnabled: false }
  );
  assert.ok(now.content.includes("ISO 时间"));

  const blocked = await executeTool(
    {
      id: "fetch-test",
      type: "function",
      function: {
        name: "fetch_url",
        arguments: JSON.stringify({ url: "http://127.0.0.1:4000/health" })
      }
    },
    { knowledgeBaseId: null, webSearchEnabled: false, webFetchEnabled: true }
  );
  assert.equal(blocked.error, true);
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

  assert.equal(
    validateFileSignature(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), ".png"),
    null
  );
  assert.ok(validateFileSignature(Buffer.from("not a png"), ".png"));
  assert.equal(validateFileSignature(Buffer.from([0xff, 0xd8, 0xff, 0xe0]), ".jpg"), null);
  assert.ok(validateFileSignature(Buffer.from([0xff, 0xd8, 0x00]), ".jpeg"));
  assert.equal(validateFileSignature(Buffer.from("GIF89a"), ".gif"), null);
  assert.ok(validateFileSignature(Buffer.from("GIF00a"), ".gif"));
  assert.equal(validateFileSignature(Buffer.from("RIFF0000WEBP"), ".webp"), null);
  assert.ok(validateFileSignature(Buffer.from("RIFF0000PNG "), ".webp"));
});
