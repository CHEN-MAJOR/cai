import type { UsageDay, UsageModelBreakdown, UsageSummary, UsageTotals } from "@cai/shared";
import type { FastifyInstance } from "fastify";
import { env } from "../../config/env.js";
import { resolveUser } from "../../lib/identity.js";
import { prisma } from "../../lib/prisma.js";

export async function usageRoutes(app: FastifyInstance) {
  app.get(
    "/usage",
    { config: { rateLimit: { max: 60, timeWindow: "1 minute" } } },
    async (request) => {
      const user = await resolveUser(request);
      return getUsageSummary(user.id);
    }
  );
}

async function getUsageSummary(userId: string): Promise<UsageSummary> {
  const weekStart = startOfWeek(new Date());
  const weekEnd = addDays(weekStart, 7);

  const [weekConversations, weekMessages, allTime, allTimeActiveConversations] =
    await Promise.all([
      prisma.conversation.count({
        where: { userId, createdAt: { gte: weekStart, lt: weekEnd } }
      }),
      prisma.message.findMany({
        where: {
          conversation: { userId },
          createdAt: { gte: weekStart, lt: weekEnd }
        },
        select: {
          conversationId: true,
          role: true,
          aiProvider: true,
          aiModel: true,
          promptTokens: true,
          completionTokens: true,
          totalTokens: true,
          createdAt: true
        }
      }),
      getAllTimeTotals(userId),
      prisma.message.groupBy({
        by: ["conversationId"],
        where: { conversation: { userId } }
      })
    ]);

  const assistantMessages = weekMessages.filter(
    (message) => message.role === "ASSISTANT"
  );
  const weekTotals: UsageTotals = {
    conversations: weekConversations,
    activeConversations: new Set(
      weekMessages.map((message) => message.conversationId)
    ).size,
    messages: weekMessages.length,
    userMessages: weekMessages.filter((message) => message.role === "USER").length,
    assistantMessages: assistantMessages.length,
    promptTokens: sumTokens(assistantMessages, "promptTokens"),
    completionTokens: sumTokens(assistantMessages, "completionTokens"),
    totalTokens: sumTokens(assistantMessages, "totalTokens")
  };

  return {
    weekStart: weekStart.toISOString(),
    weekEnd: weekEnd.toISOString(),
    week: weekTotals,
    allTime: {
      ...allTime,
      activeConversations: allTimeActiveConversations.length
    },
    byModel: buildModelBreakdown(assistantMessages),
    byDay: buildDailyUsage(weekMessages, weekStart),
    quota: buildQuota(weekTotals.totalTokens)
  };
}

async function getAllTimeTotals(userId: string): Promise<UsageTotals> {
  const [
    conversations,
    messages,
    userMessages,
    assistantMessages,
    tokenTotals
  ] = await Promise.all([
    prisma.conversation.count({ where: { userId } }),
    prisma.message.count({ where: { conversation: { userId } } }),
    prisma.message.count({
      where: { conversation: { userId }, role: "USER" }
    }),
    prisma.message.count({
      where: { conversation: { userId }, role: "ASSISTANT" }
    }),
    prisma.message.aggregate({
      where: { conversation: { userId }, role: "ASSISTANT" },
      _sum: {
        promptTokens: true,
        completionTokens: true,
        totalTokens: true
      }
    })
  ]);

  return {
    conversations,
    activeConversations: 0,
    messages,
    userMessages,
    assistantMessages,
    promptTokens: tokenTotals._sum.promptTokens ?? 0,
    completionTokens: tokenTotals._sum.completionTokens ?? 0,
    totalTokens: tokenTotals._sum.totalTokens ?? 0
  };
}

function buildModelBreakdown(
  messages: Array<{
    aiProvider: string | null;
    aiModel: string | null;
    promptTokens: number | null;
    completionTokens: number | null;
    totalTokens: number | null;
  }>
): UsageModelBreakdown[] {
  const groups = new Map<string, UsageModelBreakdown>();

  for (const message of messages) {
    const provider = message.aiProvider ?? null;
    const model = message.aiModel ?? null;
    const key = `${provider ?? ""}::${model ?? ""}`;
    const group = groups.get(key) ?? {
      provider,
      model,
      messages: 0,
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0
    };
    group.messages += 1;
    group.promptTokens += message.promptTokens ?? 0;
    group.completionTokens += message.completionTokens ?? 0;
    group.totalTokens += message.totalTokens ?? 0;
    groups.set(key, group);
  }

  return [...groups.values()].sort(
    (left, right) =>
      right.totalTokens - left.totalTokens || right.messages - left.messages
  );
}

function buildDailyUsage(
  messages: Array<{ createdAt: Date; role: string; totalTokens: number | null }>,
  weekStart: Date
): UsageDay[] {
  const days = new Map<string, UsageDay>();

  for (let index = 0; index < 7; index += 1) {
    const date = addDays(weekStart, index);
    const key = localDateKey(date);
    days.set(key, { date: key, messages: 0, totalTokens: 0 });
  }

  for (const message of messages) {
    const key = localDateKey(message.createdAt);
    const day = days.get(key);
    if (!day) continue;
    day.messages += 1;
    if (message.role === "ASSISTANT") {
      day.totalTokens += message.totalTokens ?? 0;
    }
  }

  return [...days.values()];
}

function buildQuota(used: number) {
  const weeklyTokenLimit = env.WEEKLY_TOKEN_QUOTA;
  if (weeklyTokenLimit <= 0) {
    return {
      weeklyTokenLimit: 0,
      used,
      remaining: null,
      percent: null
    };
  }

  return {
    weeklyTokenLimit,
    used,
    remaining: Math.max(0, weeklyTokenLimit - used),
    percent: Math.min(100, Math.round((used / weeklyTokenLimit) * 1000) / 10)
  };
}

function sumTokens(
  messages: Array<{
    promptTokens: number | null;
    completionTokens: number | null;
    totalTokens: number | null;
  }>,
  field: "promptTokens" | "completionTokens" | "totalTokens"
) {
  return messages.reduce((total, message) => total + (message[field] ?? 0), 0);
}

function startOfWeek(date: Date) {
  const result = new Date(date);
  result.setHours(0, 0, 0, 0);
  const day = result.getDay();
  result.setDate(result.getDate() - (day === 0 ? 6 : day - 1));
  return result;
}

function addDays(date: Date, days: number) {
  const result = new Date(date);
  result.setDate(result.getDate() + days);
  return result;
}

function localDateKey(date: Date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}
