import { hashToken, randomToken } from "../../lib/auth.js";
import { prisma } from "../../lib/prisma.js";

export type AuthTokenType = "email_verify" | "password_reset";

export async function createAuthToken(userId: string, type: AuthTokenType, ttlMs: number) {
  await prisma.authToken.deleteMany({ where: { userId, type } });
  const token = randomToken();
  await prisma.authToken.create({
    data: {
      userId,
      type,
      tokenHash: hashToken(token),
      expiresAt: new Date(Date.now() + ttlMs)
    }
  });
  return token;
}

export async function consumeAuthToken(rawToken: string, type: AuthTokenType) {
  const record = await prisma.authToken.findFirst({
    where: {
      tokenHash: hashToken(rawToken.trim()),
      type,
      usedAt: null,
      expiresAt: { gt: new Date() }
    },
    include: { user: true }
  });
  if (!record) return null;

  const claimed = await prisma.authToken.updateMany({
    where: { id: record.id, usedAt: null },
    data: { usedAt: new Date() }
  });
  if (claimed.count === 0) return null;
  return record.user;
}
