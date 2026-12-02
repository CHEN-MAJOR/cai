import { env } from "../config/env.js";
import { httpError } from "./http.js";
import { prisma } from "./prisma.js";

export function isStorageQuotaExceeded(usedBytes: number, incomingBytes: number, limitMb: number) {
  if (limitMb <= 0) return false;
  return usedBytes + incomingBytes > limitMb * 1024 * 1024;
}

export async function getStorageUsed(userId: string) {
  const [attachments, documents] = await Promise.all([
    prisma.attachment.aggregate({
      where: { userId },
      _sum: { size: true }
    }),
    prisma.knowledgeDocument.aggregate({
      where: { userId },
      _sum: { size: true }
    })
  ]);
  return (attachments._sum.size ?? 0) + (documents._sum.size ?? 0);
}

export async function assertStorageQuota(userId: string, incomingBytes: number) {
  if (env.USER_STORAGE_QUOTA_MB <= 0) return;
  const used = await getStorageUsed(userId);
  if (isStorageQuotaExceeded(used, incomingBytes, env.USER_STORAGE_QUOTA_MB)) {
    throw httpError(
      413,
      `存储空间不足：当前额度为 ${env.USER_STORAGE_QUOTA_MB} MB，请删除文件或联系管理员。`
    );
  }
}
