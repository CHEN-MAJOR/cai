import type { KnowledgeCitation } from "@cai/shared";
import type { Attachment, Message } from "@prisma/client";
import { getStoredFile } from "../../lib/object-storage.js";
import { prisma } from "../../lib/prisma.js";
import type { AiChatMessage } from "../ai/ai.service.js";
import type { WebSource } from "../web/web-search.js";
import { mapRole } from "./mappers.js";

export type MessageWithAttachments = Message & { attachments: Attachment[] };

const MAX_CONTEXT_IMAGES = 4;
const MAX_CONTEXT_IMAGE_BYTES = 8 * 1024 * 1024;

export async function buildContext(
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
