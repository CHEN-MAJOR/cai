import type {
  AiConnectionTestResult,
  AiModelCatalog,
  AttachmentSummary,
  ChatMessagePage,
  ChatRole,
  ChatStreamEvent,
  ChatStreamRequest,
  ConversationGroup,
  ConversationSummary,
  KnowledgeBaseDetail,
  KnowledgeBaseSummary,
  KnowledgeCitation,
  KnowledgeDocumentSummary,
  PromptTemplate,
  UsageSummary,
  WebCitation,
  WebSearchStatus
} from "@cai/shared";
import { createBrowserId } from "../utils/id";

// In Vite dev, the web and API run on different ports, so target port 4000.
// Production builds are served by Nginx on the same origin and use /api directly.
// An explicit VITE_API_BASE_URL still takes precedence for other setups.
const configuredApiBaseUrl = import.meta.env?.VITE_API_BASE_URL?.trim();
const API_BASE_URL = (
  configuredApiBaseUrl ||
  (import.meta.env.DEV && typeof window !== "undefined"
    ? `${window.location.protocol}//${window.location.hostname}:4000`
    : "")
).replace(/\/+$/, "");
const clientIdKey = "cai-client-id";
const legacyTokenKey = "cai-auth-token";
const volatileStorage = new Map<string, string | null>();
const unsafeMethods = new Set(["POST", "PUT", "PATCH", "DELETE"]);
let csrfToken: string | null = null;

export interface AuthUser {
  id: string;
  name: string | null;
  email: string | null;
  emailVerified: boolean;
  hasPassword: boolean;
}
export interface OAuthAccountSummary {
  provider: string;
  login: string | null;
  email: string | null;
  avatarUrl: string | null;
  createdAt: string;
}
export interface AuthSessionSummary {
  id: string;
  current: boolean;
  createdAt: string;
  lastUsedAt: string;
  expiresAt: string;
  ipAddress: string | null;
  userAgent: string | null;
}
export interface AuthAuditEntry {
  id: string;
  event: string;
  success: boolean;
  ipAddress: string | null;
  userAgent: string | null;
  createdAt: string;
}

function readStorage(key: string) {
  if (volatileStorage.has(key)) return volatileStorage.get(key) ?? null;
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string) {
  try {
    window.localStorage.setItem(key, value);
    volatileStorage.delete(key);
  } catch {
    // Keep the value in memory when persistent browser storage is unavailable.
    volatileStorage.set(key, value);
  }
}

function removeStorage(key: string) {
  try {
    window.localStorage.removeItem(key);
    volatileStorage.delete(key);
  } catch {
    // The in-memory tombstone prevents a stale value from being reused.
    volatileStorage.set(key, null);
  }
}

function clientId() {
  let value = readStorage(clientIdKey);
  if (!value) {
    value = createBrowserId();
    writeStorage(clientIdKey, value);
  }
  return value;
}
function headers(json = false) {
  const result: Record<string, string> = { "x-user-id": clientId() };
  const legacyToken = readStorage(legacyTokenKey);
  if (legacyToken) result.Authorization = `Bearer ${legacyToken}`;
  if (json) result["Content-Type"] = "application/json";
  return result;
}
async function ensureCsrfToken() {
  if (csrfToken) return csrfToken;
  const response = await fetch(`${API_BASE_URL}/api/auth/csrf`, {
    credentials: "include",
    headers: { "x-user-id": clientId() }
  });
  if (!response.ok) return "";
  const payload = (await response.json()) as { csrfToken?: string };
  csrfToken = payload.csrfToken ?? "";
  return csrfToken;
}
async function apiFetch(path: string, init: RequestInit = {}, retryCsrf = true) {
  const method = (init.method ?? "GET").toUpperCase();
  const unsafe = unsafeMethods.has(method);
  if (unsafe) await ensureCsrfToken();

  const response = await fetch(`${API_BASE_URL}${path}`, {
    ...init,
    credentials: "include",
    headers: {
      ...headers(Boolean(init.body && !(init.body instanceof FormData))),
      ...(unsafe && csrfToken ? { "x-csrf-token": csrfToken } : {}),
      ...(init.headers ?? {})
    }
  });

  if (response.status === 403 && unsafe && retryCsrf) {
    const body = await response.clone().text();
    if (body.includes("请求校验失败")) {
      csrfToken = null;
      await ensureCsrfToken();
      return apiFetch(path, init, false);
    }
  }

  await ensureOk(response);
  return response;
}

export type ConversationFilter = "active" | "favorites" | "archived";
export type ConversationPage = {
  conversations: ConversationSummary[];
  hasMore: boolean;
  nextOffset: number | null;
  total: number;
  filter: ConversationFilter;
  groupId: string | null;
  groupCounts: Record<string, number>;
  ungroupedCount: number;
};
export async function fetchConversationPage(
  options: { offset?: number; limit?: number; filter?: ConversationFilter; groupId?: string | null } = {}
) {
  const params = new URLSearchParams({
    offset: String(options.offset ?? 0),
    limit: String(options.limit ?? 50),
    filter: options.filter ?? "active"
  });
  if (options.groupId) params.set("groupId", options.groupId);
  const response = await apiFetch(`/api/conversations?${params.toString()}`);
  return (await response.json()) as ConversationPage;
}
export async function searchConversations(
  query: string,
  options: { offset?: number; limit?: number; filter?: ConversationFilter; groupId?: string | null } = {}
) {
  const params = new URLSearchParams({
    q: query,
    offset: String(options.offset ?? 0),
    limit: String(options.limit ?? 50),
    filter: options.filter ?? "active"
  });
  if (options.groupId) params.set("groupId", options.groupId);
  const response = await apiFetch(`/api/conversations?${params.toString()}`);
  return (await response.json()) as ConversationPage;
}
export async function fetchAiModels() {
  const response = await apiFetch("/api/ai/models");
  return (await response.json()) as AiModelCatalog;
}
export async function testAiConnection(provider: string, model: string) {
  const response = await apiFetch("/api/ai/test", {
    method: "POST",
    body: JSON.stringify({ provider, model })
  });
  return (await response.json()) as AiConnectionTestResult;
}
export async function fetchUsageSummary() {
  const response = await apiFetch("/api/usage");
  return (await response.json()) as UsageSummary;
}
export async function fetchWebSearchStatus() {
  const response = await apiFetch("/api/web/status");
  return (await response.json()) as WebSearchStatus;
}

export async function fetchKnowledgeBases() {
  const response = await apiFetch("/api/knowledge-bases");
  return ((await response.json()) as { knowledgeBases: KnowledgeBaseSummary[] }).knowledgeBases;
}
export async function fetchKnowledgeBase(id: string) {
  const response = await apiFetch(`/api/knowledge-bases/${id}`);
  return ((await response.json()) as { knowledgeBase: KnowledgeBaseDetail }).knowledgeBase;
}
export async function createKnowledgeBase(input: { name: string; description?: string }) {
  const response = await apiFetch("/api/knowledge-bases", { method: "POST", body: JSON.stringify(input) });
  return ((await response.json()) as { knowledgeBase: KnowledgeBaseSummary }).knowledgeBase;
}
export async function updateKnowledgeBase(id: string, input: { name?: string; description?: string }) {
  const response = await apiFetch(`/api/knowledge-bases/${id}`, { method: "PATCH", body: JSON.stringify(input) });
  return ((await response.json()) as { knowledgeBase: KnowledgeBaseSummary }).knowledgeBase;
}
export async function deleteKnowledgeBase(id: string) {
  await apiFetch(`/api/knowledge-bases/${id}`, { method: "DELETE" });
}
export async function uploadKnowledgeDocument(id: string, file: File) {
  const form = new FormData();
  form.append("file", file);
  const response = await apiFetch(`/api/knowledge-bases/${id}/documents`, { method: "POST", body: form });
  return ((await response.json()) as { document: KnowledgeDocumentSummary }).document;
}
export async function createKnowledgeText(id: string, input: { name: string; content: string }) {
  const response = await apiFetch(`/api/knowledge-bases/${id}/text`, { method: "POST", body: JSON.stringify(input) });
  return ((await response.json()) as { document: KnowledgeDocumentSummary }).document;
}
export async function deleteKnowledgeDocument(id: string, documentId: string) {
  await apiFetch(`/api/knowledge-bases/${id}/documents/${documentId}`, { method: "DELETE" });
}
export async function searchKnowledge(id: string, query: string, limit = 5) {
  const response = await apiFetch(`/api/knowledge-bases/${id}/search`, {
    method: "POST",
    body: JSON.stringify({ query, limit })
  });
  return ((await response.json()) as { citations: KnowledgeCitation[] }).citations;
}
export async function reindexKnowledgeBase(id: string, force = false) {
  const response = await apiFetch(`/api/knowledge-bases/${id}/reindex`, {
    method: "POST",
    body: JSON.stringify({ force })
  });
  return (await response.json()) as {
    embedded: number;
    model: string;
    chunkCount: number;
    embeddedChunkCount: number;
  };
}
export async function fetchMessagePage(
  conversationId: string,
  options: { limit?: number; before?: string | null } = {}
) {
  const params = new URLSearchParams();
  if (options.limit) params.set("limit", String(options.limit));
  if (options.before) params.set("before", options.before);
  const suffix = params.toString() ? `?${params.toString()}` : "";
  const response = await apiFetch(`/api/conversations/${conversationId}/messages${suffix}`);
  return (await response.json()) as ChatMessagePage;
}
export async function createConversation(title?: string, groupId?: string | null) {
  const response = await apiFetch("/api/conversations", { method: "POST", body: JSON.stringify({ title, groupId }) });
  return ((await response.json()) as { conversation: ConversationSummary }).conversation;
}
export async function deleteConversation(conversationId: string) {
  await apiFetch(`/api/conversations/${conversationId}`, { method: "DELETE" });
}
export async function updateConversation(
  conversationId: string,
  updates: Partial<
    Pick<
      ConversationSummary,
      "title" | "isFavorite" | "isArchived" | "groupId" | "aiProvider" | "aiModel" | "knowledgeBaseId"
    >
  >
) {
  const response = await apiFetch(`/api/conversations/${conversationId}`, {
    method: "PATCH",
    body: JSON.stringify(updates)
  });
  return ((await response.json()) as { conversation: ConversationSummary }).conversation;
}
export async function bulkUpdateConversations(
  ids: string[],
  updates: { isFavorite?: boolean; isArchived?: boolean; groupId?: string | null }
) {
  const response = await apiFetch("/api/conversations/bulk", {
    method: "PATCH",
    body: JSON.stringify({ ids, ...updates })
  });
  return (await response.json()) as { updated: number };
}
export async function bulkDeleteConversations(ids: string[]) {
  const response = await apiFetch("/api/conversations/bulk", { method: "DELETE", body: JSON.stringify({ ids }) });
  return (await response.json()) as { deleted: number };
}

export type ConversationShareStatus = {
  active: boolean;
  createdAt: string | null;
  expiresAt: string | null;
};
export type ConversationShareLink = {
  token: string;
  url: string;
  createdAt: string;
  expiresAt: string | null;
};
export type SharedConversationPayload = {
  share: { title: string; createdAt: string; expiresAt: string | null };
  conversation: { title: string; createdAt: string; updatedAt: string };
  messages: Array<{
    role: ChatRole;
    content: string;
    createdAt: string;
    citations: KnowledgeCitation[];
    webCitations: WebCitation[];
    attachments: Array<{ id: string; name: string; mimeType: string; size: number }>;
  }>;
};
export async function fetchConversationShareStatus(conversationId: string) {
  const response = await apiFetch(`/api/conversations/${conversationId}/share`);
  return ((await response.json()) as { share: ConversationShareStatus }).share;
}
export async function createConversationShare(conversationId: string, expiresInDays: number | null) {
  const response = await apiFetch(`/api/conversations/${conversationId}/share`, {
    method: "POST",
    body: JSON.stringify({ expiresInDays })
  });
  return ((await response.json()) as { share: ConversationShareLink }).share;
}
export async function revokeConversationShare(conversationId: string) {
  await apiFetch(`/api/conversations/${conversationId}/share`, { method: "DELETE" });
}
export async function fetchSharedConversation(token: string) {
  const response = await fetch(`${API_BASE_URL}/api/public/shares/${encodeURIComponent(token)}`);
  await ensureOk(response);
  return (await response.json()) as SharedConversationPayload;
}
export async function fetchSharedAttachmentBlob(token: string, attachmentId: string) {
  const response = await fetch(
    `${API_BASE_URL}/api/public/shares/${encodeURIComponent(token)}/attachments/${encodeURIComponent(attachmentId)}/content`
  );
  await ensureOk(response);
  return response.blob();
}

export async function uploadAttachment(file: File, onProgress?: (percent: number) => void) {
  onProgress?.(10);
  const form = new FormData();
  form.append("file", file);
  const response = await apiFetch("/api/attachments", { method: "POST", body: form });
  onProgress?.(100);
  return ((await response.json()) as { attachment: AttachmentSummary }).attachment;
}
export async function deleteAttachment(id: string) {
  await apiFetch(`/api/attachments/${id}`, { method: "DELETE" });
}
export async function fetchAttachmentBlob(id: string) {
  const response = await apiFetch(`/api/attachments/${id}/content`);
  return response.blob();
}

export async function fetchGroups() {
  const response = await apiFetch("/api/groups");
  return ((await response.json()) as { groups: ConversationGroup[] }).groups;
}
export async function createGroup(name: string) {
  const response = await apiFetch("/api/groups", { method: "POST", body: JSON.stringify({ name }) });
  return ((await response.json()) as { group: ConversationGroup }).group;
}
export async function updateGroup(
  id: string,
  updates: Partial<Pick<ConversationGroup, "name" | "color" | "sortOrder">>
) {
  const response = await apiFetch(`/api/groups/${id}`, { method: "PATCH", body: JSON.stringify(updates) });
  return ((await response.json()) as { group: ConversationGroup }).group;
}
export async function deleteGroup(id: string) {
  await apiFetch(`/api/groups/${id}`, { method: "DELETE" });
}

export async function fetchPrompts() {
  const response = await apiFetch("/api/prompts");
  return ((await response.json()) as { prompts: PromptTemplate[] }).prompts;
}
export async function createPrompt(input: Pick<PromptTemplate, "title" | "content" | "category">) {
  const response = await apiFetch("/api/prompts", { method: "POST", body: JSON.stringify(input) });
  return ((await response.json()) as { prompt: PromptTemplate }).prompt;
}
export async function updatePrompt(id: string, input: Partial<Pick<PromptTemplate, "title" | "content" | "category">>) {
  const response = await apiFetch(`/api/prompts/${id}`, { method: "PATCH", body: JSON.stringify(input) });
  return ((await response.json()) as { prompt: PromptTemplate }).prompt;
}
export async function deletePrompt(id: string) {
  await apiFetch(`/api/prompts/${id}`, { method: "DELETE" });
}

export async function register(input: { email: string; password: string; name?: string; rememberMe?: boolean }) {
  return authenticate("/api/auth/register", input);
}
export async function login(input: { email: string; password: string; rememberMe?: boolean }) {
  return authenticate("/api/auth/login", input);
}
async function authenticate(path: string, input: object) {
  const response = await apiFetch(path, { method: "POST", body: JSON.stringify(input) });
  const payload = (await response.json()) as { user: AuthUser };
  removeStorage(legacyTokenKey);
  return payload.user;
}
export async function fetchCurrentUser() {
  try {
    const response = await apiFetch("/api/auth/me");
    const payload = (await response.json()) as { user: AuthUser; authenticated: boolean; csrfToken?: string };
    if (payload.csrfToken) csrfToken = payload.csrfToken;
    removeStorage(legacyTokenKey);
    return { user: payload.user, authenticated: payload.authenticated };
  } catch (error) {
    if ((error as { status?: number }).status === 401) removeStorage(legacyTokenKey);
    throw error;
  }
}
export async function changePassword(input: { currentPassword?: string; newPassword: string }) {
  const response = await apiFetch("/api/auth/password", {
    method: "PATCH",
    body: JSON.stringify(input)
  });
  return ((await response.json()) as { user: AuthUser }).user;
}
export async function requestEmailVerification() {
  const response = await apiFetch("/api/auth/email/verification", { method: "POST" });
  return (await response.json()) as { sent: boolean; alreadyVerified?: boolean; devToken?: string };
}
export async function verifyEmail(token: string) {
  const response = await apiFetch("/api/auth/email/verify", {
    method: "POST",
    body: JSON.stringify({ token })
  });
  return (await response.json()) as { verified: boolean; user: AuthUser };
}
export async function requestPasswordReset(email: string) {
  const response = await apiFetch("/api/auth/password/forgot", {
    method: "POST",
    body: JSON.stringify({ email })
  });
  return (await response.json()) as { ok: boolean; devToken?: string };
}
export async function resetPassword(token: string, newPassword: string) {
  await apiFetch("/api/auth/password/reset", {
    method: "POST",
    body: JSON.stringify({ token, newPassword })
  });
}
export async function fetchAuthSessions() {
  const response = await apiFetch("/api/auth/sessions");
  return ((await response.json()) as { sessions: AuthSessionSummary[] }).sessions;
}
export async function revokeAuthSession(id: string) {
  await apiFetch(`/api/auth/sessions/${encodeURIComponent(id)}`, { method: "DELETE" });
}
export async function fetchAuthAudit() {
  const response = await apiFetch("/api/auth/audit");
  return ((await response.json()) as { logs: AuthAuditEntry[] }).logs;
}
export async function exportAccountData() {
  const response = await apiFetch("/api/auth/export");
  const blob = await response.blob();
  const disposition = response.headers.get("content-disposition") ?? "";
  const filename = /filename="([^"]+)"/.exec(disposition)?.[1] ?? `cai-export-${Date.now()}.json`;
  return { blob, filename };
}
export async function deleteAccount(input: { password: string; confirmation: string }) {
  await apiFetch("/api/auth/account", {
    method: "DELETE",
    body: JSON.stringify(input)
  });
}
export async function fetchAuthProviders() {
  const response = await apiFetch("/api/auth/providers");
  return (await response.json()) as { github: boolean; google: boolean };
}
export function startGithubLogin() {
  window.location.href = `${API_BASE_URL}/api/auth/oauth/github/start`;
}
export function startGithubLink() {
  window.location.href = `${API_BASE_URL}/api/auth/oauth/github/start?mode=link`;
}
export function startGoogleLogin() {
  window.location.href = `${API_BASE_URL}/api/auth/oauth/google/start`;
}
export function startGoogleLink() {
  window.location.href = `${API_BASE_URL}/api/auth/oauth/google/start?mode=link`;
}
export async function fetchOAuthAccounts() {
  const response = await apiFetch("/api/auth/oauth/accounts");
  return ((await response.json()) as { accounts: OAuthAccountSummary[] }).accounts;
}
export async function unlinkGithub() {
  await apiFetch("/api/auth/oauth/github", { method: "DELETE" });
}
export async function unlinkGoogle() {
  await apiFetch("/api/auth/oauth/google", { method: "DELETE" });
}
export async function logout() {
  try {
    await apiFetch("/api/auth/session", { method: "DELETE" });
  } finally {
    removeStorage(legacyTokenKey);
  }
}
export async function logoutAllSessions() {
  try {
    await apiFetch("/api/auth/sessions", { method: "DELETE" });
  } finally {
    removeStorage(legacyTokenKey);
  }
}

export async function streamChat(
  request: ChatStreamRequest,
  onEvent: (event: ChatStreamEvent) => void,
  signal?: AbortSignal
) {
  const buildRequest = () => ({
    method: "POST",
    credentials: "include" as const,
    headers: {
      ...headers(true),
      ...(csrfToken ? { "x-csrf-token": csrfToken } : {})
    },
    body: JSON.stringify(request),
    signal
  });

  await ensureCsrfToken();
  let response = await fetch(`${API_BASE_URL}/api/chat/stream`, buildRequest());
  if (response.status === 403) {
    const body = await response.clone().text();
    if (body.includes("请求校验失败")) {
      csrfToken = null;
      await ensureCsrfToken();
      response = await fetch(`${API_BASE_URL}/api/chat/stream`, buildRequest());
    }
  }
  await ensureOk(response);
  if (!response.body) throw new Error("当前浏览器不支持流式响应。");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let receivedDone = false;
  let streamError = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, "\n");
    const parsed = parseSseBuffer(buffer);
    buffer = parsed.remainder;
    for (const data of parsed.events) {
      try {
        const event = JSON.parse(data) as ChatStreamEvent;
        if (event.type === "message_done") receivedDone = true;
        if (event.type === "error") streamError = event.message;
        onEvent(event);
      } catch {
        /* Ignore malformed keep-alive events. */
      }
    }
  }
  if (streamError) throw new Error(streamError);
  if (!receivedDone) throw new Error("连接提前结束，回答可能不完整，请重新发送。");
}
function parseSseBuffer(buffer: string) {
  const events: string[] = [];
  let remainder = buffer;
  let boundary = remainder.indexOf("\n\n");
  while (boundary !== -1) {
    const raw = remainder.slice(0, boundary);
    remainder = remainder.slice(boundary + 2);
    const data = raw
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trim())
      .join("\n");
    if (data) events.push(data);
    boundary = remainder.indexOf("\n\n");
  }
  return { events, remainder };
}
async function ensureOk(response: Response) {
  if (response.ok) return;
  const body = await response.text();
  let message: string;
  try {
    const payload = JSON.parse(body) as { message?: string; error?: string | object };
    message = typeof payload.error === "string" ? payload.error : (payload.message ?? "");
  } catch {
    message = body;
  }
  const error = new Error(message || `请求失败（${response.status}）`) as Error & { status?: number };
  error.status = response.status;
  throw error;
}
