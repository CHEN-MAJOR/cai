import type {
  AiModelOption,
  AiModelSelection,
  AttachmentSummary,
  ChatMessage,
  ConversationSummary,
  KnowledgeBaseSummary,
  WebSearchStatus
} from "@cai/shared";
import { defineStore } from "pinia";
import { computed, ref, watch } from "vue";
import {
  bulkDeleteConversations as bulkDeleteConversationsApi,
  bulkUpdateConversations as bulkUpdateConversationsApi,
  deleteConversation,
  fetchAiModels,
  fetchConversationPage,
  fetchKnowledgeBases,
  fetchMessagePage,
  fetchWebSearchStatus,
  streamChat,
  updateConversation,
  type ConversationFilter
} from "../services/api";
import { createBrowserId } from "../utils/id";
import { buildActivePath, parentKey } from "../utils/messagePath";

const pendingConversationId = "pending";
const modelSelectionStorageKey = "cai-model-selection";
const temperatureStorageKey = "cai-temperature";
const maxTokensStorageKey = "cai-max-tokens";
const webSearchStorageKey = "cai-web-search";
const agentStorageKey = "cai-agent";
const MESSAGE_PAGE_SIZE = 50;
const CONVERSATION_PAGE_SIZE = 50;
type SendOptions = {
  attachments?: AttachmentSummary[];
  replaceFromMessageId?: string;
  regenerateFromMessageId?: string;
};

export const useChatStore = defineStore("chat", () => {
  const conversations = ref<ConversationSummary[]>([]);
  const allMessages = ref<ChatMessage[]>([]);
  const activeConversationId = ref<string | null>(null);
  const branchSelections = ref<Record<string, string>>({});
  const isLoadingConversations = ref(false);
  const isLoadingMoreConversations = ref(false);
  const hasMoreConversations = ref(false);
  const nextConversationOffset = ref<number | null>(null);
  const conversationFilter = ref<ConversationFilter>("active");
  const conversationGroupId = ref<string | null>(null);
  const conversationTotal = ref(0);
  const conversationGroupCounts = ref<Record<string, number>>({});
  const conversationUngroupedCount = ref(0);
  const isLoadingMessages = ref(false);
  const isLoadingOlderMessages = ref(false);
  const hasMoreMessages = ref(false);
  const olderMessagesCursor = ref<string | null>(null);
  const isStreaming = ref(false);
  const isReceiving = ref(false);
  const errorMessage = ref("");
  const isServiceAvailable = ref<boolean | null>(null);
  const aiModels = ref<AiModelOption[]>([]);
  const aiDefaultSelection = ref<AiModelSelection | null>(null);
  const selectedAiProvider = ref("");
  const selectedAiModel = ref("");
  const temperature = ref(readStoredNumber(temperatureStorageKey, 0.7, 0, 2));
  const maxTokens = ref(readStoredNumber(maxTokensStorageKey, 0, 0, 100_000));
  const knowledgeBases = ref<KnowledgeBaseSummary[]>([]);
  const selectedKnowledgeBaseId = ref<string | null>(null);
  const webSearchEnabled = ref(readStoredBooleanValue(webSearchStorageKey, false));
  const webSearchStatus = ref<WebSearchStatus | null>(null);
  const agentEnabled = ref(readStoredBooleanValue(agentStorageKey, false));
  const activeToolLabel = ref("");
  const isLoadingAiModels = ref(false);
  let errorTimer: ReturnType<typeof setTimeout> | undefined;
  let streamController: AbortController | null = null;
  let conversationRequestId = 0;
  const messageRenderKeys = new Map<string, string>();

  const activeConversation = computed(() => conversations.value.find((item) => item.id === activeConversationId.value));
  const messages = computed(() => buildActivePath(allMessages.value, branchSelections.value));
  const selectedAiOption = computed(
    () =>
      aiModels.value.find(
        (item) => item.provider === selectedAiProvider.value && item.model === selectedAiModel.value
      ) ?? null
  );
  const selectedKnowledgeBase = computed(
    () => knowledgeBases.value.find((item) => item.id === selectedKnowledgeBaseId.value) ?? null
  );
  const webSearchAvailable = computed(() => Boolean(webSearchStatus.value?.enabled));

  async function loadConversations() {
    const requestId = ++conversationRequestId;
    isLoadingConversations.value = true;
    clearError();
    try {
      const page = await fetchConversationPage({
        offset: 0,
        limit: CONVERSATION_PAGE_SIZE,
        filter: conversationFilter.value,
        groupId: conversationGroupId.value
      });
      if (requestId !== conversationRequestId) return;
      conversations.value = page.conversations;
      hasMoreConversations.value = page.hasMore;
      nextConversationOffset.value = page.nextOffset;
      conversationTotal.value = page.total;
      conversationGroupCounts.value = page.groupCounts;
      conversationUngroupedCount.value = page.ungroupedCount;
      isServiceAvailable.value = true;
      if (!activeConversationId.value && conversations.value[0]) await selectConversation(conversations.value[0].id);
      else {
        applyConversationSelection(activeConversation.value);
        applyConversationKnowledgeBase(activeConversation.value);
      }
    } catch (error) {
      if (requestId === conversationRequestId) {
        isServiceAvailable.value = false;
        showError(error);
      }
    } finally {
      if (requestId === conversationRequestId) isLoadingConversations.value = false;
    }
  }

  async function loadMoreConversations() {
    const offset = nextConversationOffset.value;
    if (offset === null || isLoadingMoreConversations.value || isLoadingConversations.value) return;
    const requestId = conversationRequestId;
    isLoadingMoreConversations.value = true;
    clearError();
    try {
      const page = await fetchConversationPage({
        offset,
        limit: CONVERSATION_PAGE_SIZE,
        filter: conversationFilter.value,
        groupId: conversationGroupId.value
      });
      if (requestId !== conversationRequestId) return;
      const knownIds = new Set(conversations.value.map((item) => item.id));
      conversations.value = [...conversations.value, ...page.conversations.filter((item) => !knownIds.has(item.id))];
      hasMoreConversations.value = page.hasMore;
      nextConversationOffset.value = page.nextOffset;
      conversationTotal.value = page.total;
      conversationGroupCounts.value = page.groupCounts;
      conversationUngroupedCount.value = page.ungroupedCount;
    } catch (error) {
      if (requestId === conversationRequestId) showError(error);
    } finally {
      isLoadingMoreConversations.value = false;
    }
  }

  async function setConversationFilter(filter: ConversationFilter) {
    if (conversationFilter.value === filter) return;
    conversationFilter.value = filter;
    await loadConversations();
  }

  async function setConversationGroup(groupId: string | null) {
    if (conversationGroupId.value === groupId) return;
    conversationGroupId.value = groupId;
    await loadConversations();
  }

  function resetConversationQuery() {
    conversationFilter.value = "active";
    conversationGroupId.value = null;
  }

  async function loadAiModels() {
    isLoadingAiModels.value = true;
    try {
      const catalog = await fetchAiModels();
      aiModels.value = catalog.models;
      aiDefaultSelection.value = catalog.defaultSelection;
      const conversation = activeConversation.value;
      if (conversation?.aiProvider && conversation.aiModel && hasModel(conversation.aiProvider, conversation.aiModel)) {
        applySelection({ provider: conversation.aiProvider, model: conversation.aiModel }, false);
        return;
      }
      if (
        selectedAiProvider.value &&
        selectedAiModel.value &&
        hasModel(selectedAiProvider.value, selectedAiModel.value)
      ) {
        return;
      }
      const stored = readStoredModelSelection();
      const candidate = stored && hasModel(stored.provider, stored.model) ? stored : catalog.defaultSelection;
      if (candidate && hasModel(candidate.provider, candidate.model)) {
        applySelection(candidate, false);
      }
    } catch (error) {
      showError(error);
    } finally {
      isLoadingAiModels.value = false;
    }
  }

  async function selectAiModel(provider: string, model: string) {
    if (!hasModel(provider, model) || isStreaming.value) return false;
    const conversation = activeConversation.value;
    const previous =
      conversation?.aiProvider && conversation.aiModel
        ? { provider: conversation.aiProvider, model: conversation.aiModel }
        : null;
    applySelection({ provider, model });
    if (!conversation) return true;
    try {
      upsertConversation(await updateConversation(conversation.id, { aiProvider: provider, aiModel: model }));
      return true;
    } catch (error) {
      if (previous) applySelection(previous, false);
      showError(error);
      return false;
    }
  }

  function hasModel(provider: string, model: string) {
    return aiModels.value.some((item) => item.provider === provider && item.model === model);
  }

  function applySelection(selection: AiModelSelection, persist = true) {
    selectedAiProvider.value = selection.provider;
    selectedAiModel.value = selection.model;
    if (persist) writeStoredModelSelection(selection);
  }

  function applyConversationSelection(conversation: ConversationSummary | null | undefined) {
    if (conversation?.aiProvider && conversation.aiModel && hasModel(conversation.aiProvider, conversation.aiModel)) {
      applySelection({ provider: conversation.aiProvider, model: conversation.aiModel }, false);
      return;
    }
    const stored = readStoredModelSelection();
    if (stored && hasModel(stored.provider, stored.model)) {
      applySelection(stored, false);
      return;
    }
    if (aiDefaultSelection.value && hasModel(aiDefaultSelection.value.provider, aiDefaultSelection.value.model)) {
      applySelection(aiDefaultSelection.value, false);
    }
  }

  async function loadKnowledgeBases() {
    try {
      knowledgeBases.value = await fetchKnowledgeBases();
    } catch (error) {
      showError(error);
    }
  }

  async function loadWebSearchStatus() {
    try {
      webSearchStatus.value = await fetchWebSearchStatus();
    } catch (error) {
      showError(error);
    }
  }

  function toggleWebSearch() {
    webSearchEnabled.value = !webSearchEnabled.value;
  }

  function toggleAgent() {
    agentEnabled.value = !agentEnabled.value;
  }

  async function selectKnowledgeBase(knowledgeBaseId: string | null) {
    selectedKnowledgeBaseId.value = knowledgeBaseId;
    const conversation = activeConversation.value;
    if (!conversation) return true;
    try {
      upsertConversation(await updateConversation(conversation.id, { knowledgeBaseId }));
      return true;
    } catch (error) {
      showError(error);
      return false;
    }
  }

  function applyConversationKnowledgeBase(conversation: ConversationSummary | null | undefined) {
    selectedKnowledgeBaseId.value = conversation?.knowledgeBaseId ?? null;
  }

  async function selectConversation(conversationId: string) {
    if (isStreaming.value) return;
    activeConversationId.value = conversationId;
    isLoadingMessages.value = true;
    branchSelections.value = {};
    clearError();
    try {
      messageRenderKeys.clear();
      const page = await fetchMessagePage(conversationId, { limit: MESSAGE_PAGE_SIZE });
      allMessages.value = page.messages.filter((message) => message.role !== "assistant" || message.content.trim());
      hasMoreMessages.value = page.hasMore;
      olderMessagesCursor.value = page.nextCursor;
      isServiceAvailable.value = true;
      applyConversationSelection(conversations.value.find((item) => item.id === conversationId));
      applyConversationKnowledgeBase(conversations.value.find((item) => item.id === conversationId));
    } catch (error) {
      isServiceAvailable.value = false;
      showError(error);
    } finally {
      isLoadingMessages.value = false;
    }
  }

  async function loadOlderMessages() {
    const conversationId = activeConversationId.value;
    const before = olderMessagesCursor.value;
    if (!conversationId || !before || !hasMoreMessages.value || isLoadingOlderMessages.value || isLoadingMessages.value)
      return;
    isLoadingOlderMessages.value = true;
    try {
      const page = await fetchMessagePage(conversationId, { limit: MESSAGE_PAGE_SIZE, before });
      const existing = new Set(allMessages.value.map((message) => message.id));
      allMessages.value = [
        ...page.messages.filter(
          (message) => !existing.has(message.id) && (message.role !== "assistant" || message.content.trim())
        ),
        ...allMessages.value
      ];
      hasMoreMessages.value = page.hasMore;
      olderMessagesCursor.value = page.nextCursor;
      isServiceAvailable.value = true;
    } catch (error) {
      showError(error);
    } finally {
      isLoadingOlderMessages.value = false;
    }
  }

  async function buildConversationExport() {
    const conversationId = activeConversationId.value;
    if (!conversationId) return null;
    let before: string | null = null;
    let all: ChatMessage[] = [];
    for (let pageIndex = 0; pageIndex < 1_000; pageIndex += 1) {
      const page = await fetchMessagePage(conversationId, { limit: 100, before });
      all = [...page.messages, ...all];
      if (!page.hasMore || !page.nextCursor) break;
      before = page.nextCursor;
    }
    const path = buildActivePath(all, branchSelections.value).filter(
      (message) => message.role !== "assistant" || message.content.trim()
    );
    return {
      title: conversations.value.find((item) => item.id === conversationId)?.title ?? "CAI 对话",
      messages: path
    };
  }

  function startNewConversation() {
    if (isStreaming.value) return;
    activeConversationId.value = null;
    allMessages.value = [];
    messageRenderKeys.clear();
    branchSelections.value = {};
    hasMoreMessages.value = false;
    olderMessagesCursor.value = null;
    isLoadingOlderMessages.value = false;
    applyConversationSelection(null);
    clearError();
  }

  async function removeConversation(conversationId: string) {
    if (isStreaming.value) return false;
    try {
      const removed = conversations.value.find((item) => item.id === conversationId);
      await deleteConversation(conversationId);
      conversations.value = conversations.value.filter((item) => item.id !== conversationId);
      conversationTotal.value = Math.max(0, conversationTotal.value - 1);
      if (removed?.groupId)
        conversationGroupCounts.value[removed.groupId] = Math.max(
          0,
          (conversationGroupCounts.value[removed.groupId] ?? 0) - 1
        );
      else if (removed) conversationUngroupedCount.value = Math.max(0, conversationUngroupedCount.value - 1);
      if (activeConversationId.value === conversationId) {
        const next = conversations.value.find((item) => !item.isArchived);
        if (next) await selectConversation(next.id);
        else startNewConversation();
      }
      return true;
    } catch (error) {
      showError(error);
      return false;
    }
  }

  async function editConversation(
    conversationId: string,
    updates: Partial<Pick<ConversationSummary, "title" | "isFavorite" | "isArchived" | "groupId">>
  ) {
    try {
      upsertConversation(await updateConversation(conversationId, updates));
      sortConversations();
      if (updates.isFavorite !== undefined || updates.isArchived !== undefined || updates.groupId !== undefined)
        await loadConversations();
      return true;
    } catch (error) {
      showError(error);
      return false;
    }
  }

  async function bulkUpdateConversationList(
    ids: string[],
    updates: { isFavorite?: boolean; isArchived?: boolean; groupId?: string | null }
  ) {
    if (!ids.length) return false;
    try {
      await bulkUpdateConversationsApi(ids, updates);
      await loadConversations();
      return true;
    } catch (error) {
      showError(error);
      return false;
    }
  }

  async function bulkRemoveConversationList(ids: string[]) {
    if (!ids.length || isStreaming.value) return false;
    try {
      await bulkDeleteConversationsApi(ids);
      if (activeConversationId.value && ids.includes(activeConversationId.value)) startNewConversation();
      await loadConversations();
      return true;
    } catch (error) {
      showError(error);
      return false;
    }
  }

  async function sendMessage(content: string, options: SendOptions = {}) {
    const message = content.trim();
    if (!message || isStreaming.value) return;
    const visible = messages.value;
    const replaceTarget = options.replaceFromMessageId
      ? allMessages.value.find((item) => item.id === options.replaceFromMessageId)
      : undefined;
    const parentMessageId = replaceTarget ? replaceTarget.parentMessageId : (visible.at(-1)?.id ?? null);
    const regenerateTarget = options.regenerateFromMessageId
      ? allMessages.value.find((item) => item.id === options.regenerateFromMessageId)
      : undefined;
    const localUser = regenerateTarget
      ? null
      : makeLocalMessage("user", message, parentMessageId, options.attachments ?? []);
    const assistantParentId = regenerateTarget?.id ?? localUser!.id;
    const localAssistant = makeLocalMessage("assistant", "", assistantParentId);
    const localAssistantId = localAssistant.id;
    if (localUser) {
      messageRenderKeys.set(localUser.id, localUser.id);
      allMessages.value.push(localUser);
      branchSelections.value[parentKey(localUser.parentMessageId)] = localUser.id;
    }
    messageRenderKeys.set(localAssistant.id, localAssistant.id);
    allMessages.value.push(localAssistant);
    branchSelections.value[parentKey(assistantParentId)] = localAssistant.id;
    isStreaming.value = true;
    isReceiving.value = true;
    clearError();
    const controller = new AbortController();
    streamController = controller;
    let streamCompleted = false;

    try {
      await streamChat(
        {
          conversationId: activeConversationId.value ?? undefined,
          message,
          attachmentIds: options.attachments?.map((file) => file.id),
          parentMessageId: replaceTarget ? undefined : (parentMessageId ?? undefined),
          replaceFromMessageId: options.replaceFromMessageId,
          regenerateFromMessageId: options.regenerateFromMessageId,
          provider: selectedAiProvider.value || undefined,
          model: selectedAiModel.value || undefined,
          knowledgeBaseId: selectedKnowledgeBaseId.value,
          webSearch: webSearchEnabled.value,
          agent: agentEnabled.value,
          temperature: temperature.value,
          maxTokens: maxTokens.value > 0 ? maxTokens.value : undefined
        },
        (event) => {
          if (event.type === "conversation") {
            activeConversationId.value = event.conversation.id;
            upsertConversation(event.conversation);
            applyConversationSelection(event.conversation);
            applyConversationKnowledgeBase(event.conversation);
            movePendingMessages(event.conversation.id);
          } else if (event.type === "user_message" && localUser) {
            replaceLocalMessage(localUser.id, event.message);
            patchMessage(localAssistantId, { parentMessageId: event.message.id });
            branchSelections.value[parentKey(event.message.parentMessageId)] = event.message.id;
            branchSelections.value[parentKey(event.message.id)] = localAssistantId;
          } else if (event.type === "reasoning_delta") {
            patchMessage(localAssistantId, (current) => ({
              reasoningContent: (current.reasoningContent ?? "") + event.delta
            }));
          } else if (event.type === "message_delta") {
            patchMessage(localAssistantId, (current) => ({ content: current.content + event.delta }));
          } else if (event.type === "tool_status") {
            activeToolLabel.value = event.status === "start" ? event.label : "";
          } else if (event.type === "message_done") {
            streamCompleted = true;
            activeToolLabel.value = "";
            replaceLocalMessage(localAssistantId, event.message);
            branchSelections.value[parentKey(event.message.parentMessageId)] = event.message.id;
            isReceiving.value = false;
          } else if (event.type === "error") showError(event.message);
        },
        controller.signal
      );
      if (activeConversationId.value)
        syncServerMessages((await fetchMessagePage(activeConversationId.value, { limit: MESSAGE_PAGE_SIZE })).messages);
      await loadConversations();
    } catch (error) {
      if (controller.signal.aborted) {
        const currentAssistant = allMessages.value.find((item) => item.id === localAssistantId);
        allMessages.value = allMessages.value.filter((item) => item.id !== localAssistantId || item.content.trim());
        if (!currentAssistant?.content.trim()) messageRenderKeys.delete(localAssistantId);
      } else {
        if (!streamCompleted) patchMessage(localAssistantId, { content: "发送失败，请稍后再试。" });
        // 同步服务端消息，移除只在本地存在的失败占位，避免下一次发送引用失效的父消息。
        if (activeConversationId.value) {
          allMessages.value = allMessages.value.filter(
            (item) => item.id !== localUser?.id && item.id !== localAssistantId
          );
          try {
            syncServerMessages(
              (await fetchMessagePage(activeConversationId.value, { limit: MESSAGE_PAGE_SIZE })).messages
            );
          } catch {
            /* 保留当前失败提示 */
          }
        } else {
          await loadConversations();
        }
        // 模型/供应商错误说明后端仍在线，只有真正的网络故障才标记离线。
        if (error instanceof TypeError) isServiceAvailable.value = false;
        showError(error);
      }
    } finally {
      if (streamController === controller) streamController = null;
      activeToolLabel.value = "";
      isReceiving.value = false;
      isStreaming.value = false;
    }
  }

  function variantsFor(message: ChatMessage) {
    return allMessages.value
      .filter((item) => item.role === message.role && item.parentMessageId === message.parentMessageId)
      .sort((a, b) => a.variantIndex - b.variantIndex || a.createdAt.localeCompare(b.createdAt));
  }
  function selectVariant(message: ChatMessage) {
    branchSelections.value[parentKey(message.parentMessageId)] = message.id;
  }
  function messageRenderKey(message: ChatMessage) {
    return messageRenderKeys.get(message.id) ?? message.id;
  }
  function stopStreaming() {
    streamController?.abort();
  }
  function upsertConversation(conversation: ConversationSummary) {
    const index = conversations.value.findIndex((item) => item.id === conversation.id);
    if (index === -1) conversations.value.unshift(conversation);
    else conversations.value.splice(index, 1, conversation);
  }
  function sortConversations() {
    conversations.value.sort(
      (a, b) => Number(b.isFavorite) - Number(a.isFavorite) || b.updatedAt.localeCompare(a.updatedAt)
    );
  }
  function replaceLocalMessage(localId: string, message: ChatMessage) {
    const index = allMessages.value.findIndex((item) => item.id === localId);
    if (index === -1) return;
    const renderKey = messageRenderKeys.get(localId) ?? localId;
    messageRenderKeys.delete(localId);
    messageRenderKeys.set(message.id, renderKey);
    allMessages.value.splice(index, 1, message);
  }
  function patchMessage(
    messageId: string,
    patch: Partial<ChatMessage> | ((message: ChatMessage) => Partial<ChatMessage>)
  ) {
    const index = allMessages.value.findIndex((item) => item.id === messageId);
    if (index === -1) return;
    const current = allMessages.value[index];
    const nextPatch = typeof patch === "function" ? patch(current) : patch;
    allMessages.value.splice(index, 1, { ...current, ...nextPatch });
  }
  function syncServerMessages(messages: ChatMessage[]) {
    const serverIds = new Set(messages.map((message) => message.id));
    for (const id of messageRenderKeys.keys()) {
      if (!serverIds.has(id)) messageRenderKeys.delete(id);
    }
    const byId = new Map(allMessages.value.map((message) => [message.id, message]));
    for (const message of messages) byId.set(message.id, message);
    allMessages.value = [...byId.values()].sort(
      (left, right) => left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id)
    );
  }
  function movePendingMessages(conversationId: string) {
    allMessages.value = allMessages.value.map((message) =>
      message.conversationId === pendingConversationId ? { ...message, conversationId } : message
    );
  }
  function clearError() {
    errorMessage.value = "";
    if (errorTimer) {
      clearTimeout(errorTimer);
      errorTimer = undefined;
    }
  }
  function showError(error: unknown) {
    clearError();
    errorMessage.value = normalizeError(error);
    errorTimer = setTimeout(clearError, 8000);
  }

  watch(temperature, (value) => {
    const normalized = clampNumber(value, 0, 2, 0.7);
    if (normalized !== value) temperature.value = normalized;
    writeStoredNumber(temperatureStorageKey, normalized);
  });
  watch(maxTokens, (value) => {
    const normalized = clampInteger(value, 0, 100_000, 0);
    if (normalized !== value) maxTokens.value = normalized;
    writeStoredNumber(maxTokensStorageKey, normalized);
  });
  watch(webSearchEnabled, (value) => {
    writeStoredBooleanValue(webSearchStorageKey, value);
  });
  watch(agentEnabled, (value) => {
    writeStoredBooleanValue(agentStorageKey, value);
  });

  return {
    activeConversation,
    activeConversationId,
    activeToolLabel,
    agentEnabled,
    aiDefaultSelection,
    aiModels,
    allMessages,
    buildConversationExport,
    bulkRemoveConversationList,
    bulkUpdateConversationList,
    conversations,
    clearError,
    conversationFilter,
    conversationGroupCounts,
    conversationGroupId,
    conversationTotal,
    conversationUngroupedCount,
    editConversation,
    errorMessage,
    hasMoreConversations,
    hasMoreMessages,
    isLoadingAiModels,
    isLoadingConversations,
    isLoadingMoreConversations,
    isLoadingMessages,
    isLoadingOlderMessages,
    isReceiving,
    isStreaming,
    isServiceAvailable,
    knowledgeBases,
    loadAiModels,
    loadConversations,
    loadKnowledgeBases,
    loadMoreConversations,
    loadOlderMessages,
    loadWebSearchStatus,
    maxTokens,
    messageRenderKey,
    messages,
    nextConversationOffset,
    removeConversation,
    reportError: showError,
    resetConversationQuery,
    selectAiModel,
    selectConversation,
    selectKnowledgeBase,
    selectVariant,
    selectedAiOption,
    selectedAiModel,
    selectedAiProvider,
    selectedKnowledgeBase,
    selectedKnowledgeBaseId,
    sendMessage,
    setConversationFilter,
    setConversationGroup,
    startNewConversation,
    stopStreaming,
    temperature,
    toggleAgent,
    toggleWebSearch,
    variantsFor,
    webSearchAvailable,
    webSearchEnabled,
    webSearchStatus
  };
});

function makeLocalMessage(
  role: "user" | "assistant",
  content: string,
  parentMessageId: string | null,
  attachments: AttachmentSummary[] = []
): ChatMessage {
  return {
    id: createBrowserId(),
    conversationId: pendingConversationId,
    role,
    content,
    reasoningContent: "",
    aiProvider: null,
    aiModel: null,
    promptTokens: null,
    completionTokens: null,
    totalTokens: null,
    citations: [],
    webCitations: [],
    toolCalls: [],
    parentMessageId,
    variantIndex: 0,
    attachments,
    createdAt: new Date().toISOString()
  };
}
function normalizeError(error: unknown) {
  if (typeof error === "string") return error;
  if (error instanceof TypeError && error.message === "Failed to fetch")
    return "无法连接到 AI 服务，请确认后端服务已启动。";
  return error instanceof Error ? error.message : "请求失败，请稍后重试。";
}
function readStoredModelSelection(): AiModelSelection | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(modelSelectionStorageKey);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<AiModelSelection>;
    if (typeof parsed.provider !== "string" || typeof parsed.model !== "string") return null;
    if (!parsed.provider || !parsed.model) return null;
    return { provider: parsed.provider, model: parsed.model };
  } catch {
    return null;
  }
}
function writeStoredModelSelection(selection: AiModelSelection) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(modelSelectionStorageKey, JSON.stringify(selection));
  } catch {
    // The current session still keeps the selection in memory.
  }
}
function readStoredNumber(key: string, fallback: number, min: number, max: number) {
  if (typeof window === "undefined") return fallback;
  try {
    const raw = window.localStorage.getItem(key);
    if (raw === null) return fallback;
    return clampNumber(Number(raw), min, max, fallback);
  } catch {
    return fallback;
  }
}
function writeStoredNumber(key: string, value: number) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(key, String(value));
  } catch {
    // The current session still keeps the value in memory.
  }
}
function clampNumber(value: unknown, min: number, max: number, fallback: number) {
  const number = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, number));
}
function clampInteger(value: unknown, min: number, max: number, fallback: number) {
  return Math.round(clampNumber(value, min, max, fallback));
}
function readStoredBooleanValue(key: string, fallback: boolean) {
  if (typeof window === "undefined") return fallback;
  try {
    const raw = window.localStorage.getItem(key);
    if (raw === "true") return true;
    if (raw === "false") return false;
    return fallback;
  } catch {
    return fallback;
  }
}
function writeStoredBooleanValue(key: string, value: boolean) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(key, String(value));
  } catch {
    // The current session still keeps the value in memory.
  }
}
