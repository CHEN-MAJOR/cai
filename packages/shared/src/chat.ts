export type ChatRole = "system" | "user" | "assistant";

export interface ConversationSummary {
  id: string;
  title: string;
  isFavorite: boolean;
  isArchived: boolean;
  groupId: string | null;
  aiProvider: string | null;
  aiModel: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AiModelOption {
  provider: string;
  providerLabel: string;
  model: string;
  label: string;
  isDefault: boolean;
}

export interface AiModelSelection {
  provider: string;
  model: string;
}

export interface AiModelCatalog {
  models: AiModelOption[];
  defaultSelection: AiModelSelection;
}

export interface AttachmentSummary {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  status: "PROCESSING" | "READY" | "FAILED";
  createdAt: string;
}

export interface ChatMessage {
  id: string;
  conversationId: string;
  role: ChatRole;
  content: string;
  reasoningContent: string;
  aiProvider: string | null;
  aiModel: string | null;
  promptTokens: number | null;
  completionTokens: number | null;
  totalTokens: number | null;
  parentMessageId: string | null;
  variantIndex: number;
  attachments: AttachmentSummary[];
  createdAt: string;
}

export interface AiConnectionTestResult {
  ok: boolean;
  latencyMs: number;
  message: string;
}

export interface UsageTotals {
  conversations: number;
  activeConversations: number;
  messages: number;
  userMessages: number;
  assistantMessages: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

export interface UsageModelBreakdown {
  provider: string | null;
  model: string | null;
  messages: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

export interface UsageDay {
  date: string;
  messages: number;
  totalTokens: number;
}

export interface UsageQuota {
  weeklyTokenLimit: number;
  used: number;
  remaining: number | null;
  percent: number | null;
}

export interface UsageSummary {
  weekStart: string;
  weekEnd: string;
  week: UsageTotals;
  allTime: UsageTotals;
  byModel: UsageModelBreakdown[];
  byDay: UsageDay[];
  quota: UsageQuota;
}

export interface ConversationGroup {
  id: string;
  name: string;
  color: string;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
}

export interface PromptTemplate {
  id: string;
  title: string;
  content: string;
  category: string;
  createdAt: string;
  updatedAt: string;
}

export interface ChatStreamRequest {
  conversationId?: string;
  message: string;
  attachmentIds?: string[];
  parentMessageId?: string;
  replaceFromMessageId?: string;
  regenerateFromMessageId?: string;
  provider?: string;
  model?: string;
  temperature?: number;
  maxTokens?: number;
}

export type ChatStreamEvent =
  | { type: "conversation"; conversation: ConversationSummary }
  | { type: "user_message"; message: ChatMessage }
  | { type: "message_delta"; delta: string }
  | { type: "reasoning_delta"; delta: string }
  | { type: "message_done"; message: ChatMessage }
  | { type: "error"; message: string };
