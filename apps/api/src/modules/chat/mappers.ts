import type {
  ChatMessage,
  ChatRole,
  ConversationSummary,
  KnowledgeCitation,
  ToolCallTrace,
  WebCitation
} from "@cai/shared";
import type { Conversation, MessageRole } from "@prisma/client";
import type { MessageWithAttachments } from "./context.js";

export function mapConversation(conversation: Conversation): ConversationSummary {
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

export function mapMessage(message: MessageWithAttachments): ChatMessage {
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

export function mapRole(role: MessageRole): ChatRole {
  return role === "SYSTEM" ? "system" : role === "USER" ? "user" : "assistant";
}
