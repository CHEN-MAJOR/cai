import { env } from "../../config/env.js";
import { startOfWeek } from "../../lib/date.js";
import { httpError } from "../../lib/http.js";
import { quotaRejections } from "../../lib/metrics.js";
import { prisma } from "../../lib/prisma.js";

export function isQuotaExceeded(used: number, limit: number) {
  return limit > 0 && used >= limit;
}

export async function getWeeklyTokenUsage(userId: string) {
  const total = await prisma.message.aggregate({
    where: {
      role: "ASSISTANT",
      conversation: { userId },
      createdAt: { gte: startOfWeek(new Date()) }
    },
    _sum: { totalTokens: true }
  });
  return total._sum.totalTokens ?? 0;
}

export async function assertWeeklyTokenQuota(userId: string) {
  const limit = env.WEEKLY_TOKEN_QUOTA;
  if (limit <= 0) return;

  const used = await getWeeklyTokenUsage(userId);
  if (isQuotaExceeded(used, limit)) {
    quotaRejections.inc({ scope: "weekly_tokens" });
    throw httpError(429, "本周 Token 额度已用完，请下周再试或联系管理员。");
  }
}
