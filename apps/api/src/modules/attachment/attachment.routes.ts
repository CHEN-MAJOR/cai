import type { FastifyInstance } from "fastify";
import path from "node:path";
import { z } from "zod";
import {
  attachmentExtensions,
  extractText,
  imageMimeType,
  isImageExtension,
  sanitizeFilename,
  validateFileSignature
} from "../../lib/file-text.js";
import { resolveUser } from "../../lib/identity.js";
import { deleteStoredFile, getStoredFile, putStoredFile } from "../../lib/object-storage.js";
import { prisma } from "../../lib/prisma.js";
import { assertStorageQuota } from "../../lib/storage.js";

const attachmentParams = z.object({ id: z.string().min(1).max(191) });

export async function attachmentRoutes(app: FastifyInstance) {
  app.post("/attachments", { config: { rateLimit: { max: 20, timeWindow: "1 minute" } } }, async (request, reply) => {
    const user = await resolveUser(request);
    const part = await request.file();
    if (!part) return reply.code(400).send({ error: "请选择需要上传的文件。" });

    const extension = path.extname(part.filename).toLowerCase();
    if (!attachmentExtensions.has(extension)) {
      return reply
        .code(415)
        .send({ error: "支持 PDF、DOCX、XLSX、TXT、Markdown、CSV、JSON、LOG 和 PNG/JPEG/WebP/GIF 图片。" });
    }

    const buffer = await part.toBuffer().catch(() => null);
    if (!buffer) return reply.code(413).send({ error: "文件不能超过 10MB。" });
    if (!buffer.length) return reply.code(400).send({ error: "文件内容为空。" });

    const signatureError = validateFileSignature(buffer, extension);
    if (signatureError) return reply.code(415).send({ error: signatureError });

    await assertStorageQuota(user.id, buffer.length);

    const isImage = isImageExtension(extension);
    const mimeType = isImage ? imageMimeType(extension) : part.mimetype || "application/octet-stream";
    const storagePath = await putStoredFile(buffer, extension, "attachments", mimeType);

    try {
      const extractedText = isImage ? "" : await extractText(buffer, extension);
      const attachment = await prisma.attachment.create({
        data: {
          userId: user.id,
          name: sanitizeFilename(part.filename),
          mimeType,
          size: buffer.length,
          storagePath,
          extractedText: isImage ? null : extractedText.slice(0, 500_000),
          status: "READY"
        }
      });
      return reply.code(201).send({ attachment: mapAttachment(attachment) });
    } catch (error) {
      await deleteStoredFile(storagePath);
      request.log.warn(error);
      return reply.code(422).send({ error: "无法解析该文件，请确认文件没有损坏或加密。" });
    }
  });

  app.get("/attachments/:id/content", async (request, reply) => {
    const user = await resolveUser(request);
    const params = attachmentParams.safeParse(request.params);
    if (!params.success) return reply.code(400).send({ error: "附件参数无效。" });
    const attachment = await prisma.attachment.findFirst({
      where: { id: params.data.id, userId: user.id },
      select: { id: true, name: true, mimeType: true, storagePath: true }
    });
    if (!attachment) return reply.code(404).send({ error: "附件不存在。" });
    if (!attachment.mimeType.startsWith("image/")) {
      return reply.code(415).send({ error: "该附件不是图片。" });
    }

    const buffer = await getStoredFile(attachment.storagePath).catch(() => null);
    if (!buffer) return reply.code(404).send({ error: "附件文件不存在。" });

    reply.header("Content-Type", attachment.mimeType);
    reply.header("Cache-Control", "private, max-age=3600");
    reply.header("Content-Disposition", `inline; filename*=UTF-8''${encodeURIComponent(attachment.name)}`);
    return reply.send(buffer);
  });

  app.delete("/attachments/:id", async (request, reply) => {
    const user = await resolveUser(request);
    const params = attachmentParams.safeParse(request.params);
    if (!params.success) return reply.code(400).send({ error: "附件参数无效。" });
    const attachment = await prisma.attachment.findFirst({
      where: { id: params.data.id, userId: user.id, messageId: null }
    });
    if (!attachment) return reply.code(404).send({ error: "附件不存在或已经关联消息。" });
    await prisma.attachment.delete({ where: { id: attachment.id } });
    await deleteStoredFile(attachment.storagePath);
    return reply.code(204).send();
  });
}

function mapAttachment(attachment: {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  status: string;
  createdAt: Date;
}) {
  return {
    id: attachment.id,
    name: attachment.name,
    mimeType: attachment.mimeType,
    size: attachment.size,
    status: attachment.status,
    createdAt: attachment.createdAt.toISOString()
  };
}
