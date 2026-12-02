import type { FastifyInstance } from "fastify";
import { randomUUID } from "node:crypto";
import { mkdir, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import {
  extractText,
  sanitizeFilename,
  supportedExtensions,
  validateFileSignature
} from "../../lib/file-text.js";
import { resolveUser } from "../../lib/identity.js";
import { prisma } from "../../lib/prisma.js";
import { assertStorageQuota } from "../../lib/storage.js";

const attachmentParams = z.object({ id: z.string().min(1).max(191) });
const uploadDirectory = path.resolve(process.cwd(), "uploads");

export async function attachmentRoutes(app: FastifyInstance) {
  app.post("/attachments", { config: { rateLimit: { max: 20, timeWindow: "1 minute" } } }, async (request, reply) => {
    const user = await resolveUser(request);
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

    await mkdir(uploadDirectory, { recursive: true });
    const storageName = `${randomUUID()}${extension}`;
    const storagePath = path.join(uploadDirectory, storageName);
    await writeFile(storagePath, buffer);

    try {
      const extractedText = await extractText(buffer, extension);
      const attachment = await prisma.attachment.create({
        data: {
          userId: user.id,
          name: sanitizeFilename(part.filename),
          mimeType: part.mimetype || "application/octet-stream",
          size: buffer.length,
          storagePath,
          extractedText: extractedText.slice(0, 500_000),
          status: "READY"
        }
      });
      return reply.code(201).send({ attachment: mapAttachment(attachment) });
    } catch (error) {
      await unlink(storagePath).catch(() => undefined);
      request.log.warn(error);
      return reply.code(422).send({ error: "无法解析该文件，请确认文件没有损坏或加密。" });
    }
  });

  app.delete("/attachments/:id", async (request, reply) => {
    const user = await resolveUser(request);
    const params = attachmentParams.safeParse(request.params);
    if (!params.success) return reply.code(400).send({ error: "附件参数无效。" });
    const attachment = await prisma.attachment.findFirst({ where: { id: params.data.id, userId: user.id, messageId: null } });
    if (!attachment) return reply.code(404).send({ error: "附件不存在或已经关联消息。" });
    await prisma.attachment.delete({ where: { id: attachment.id } });
    await unlink(attachment.storagePath).catch(() => undefined);
    return reply.code(204).send();
  });
}

function mapAttachment(attachment: { id: string; name: string; mimeType: string; size: number; status: string; createdAt: Date }) {
  return {
    id: attachment.id,
    name: attachment.name,
    mimeType: attachment.mimeType,
    size: attachment.size,
    status: attachment.status,
    createdAt: attachment.createdAt.toISOString()
  };
}
