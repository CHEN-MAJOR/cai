import type { FastifyBaseLogger, FastifyReply, FastifyRequest } from "fastify";
import { randomBytes, scrypt as scryptCallback, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { env } from "../../config/env.js";
import {
  clearSessionCookie,
  EMAIL_VERIFICATION_TTL_MS,
  findSession,
  hashToken,
  randomToken,
  sessionDays,
  setSessionCookie
} from "../../lib/auth.js";
import { enqueueEmail } from "../../lib/jobs.js";
import { mailConfigured } from "../../lib/mailer.js";
import { prisma } from "../../lib/prisma.js";
import { recordAuthEvent } from "./auth-audit.js";
import { createAuthToken } from "./auth-tokens.js";

const scrypt = promisify(scryptCallback);

export const weakPasswords = new Set([
  "1234567890",
  "12345678910",
  "password1234",
  "qwertyuiop",
  "qwerty12345",
  "1111111111",
  "admin12345",
  "letmein12345",
  "iloveyou123"
]);
export const dummyPasswordHash = hashPassword(randomToken());

export type OAuthProvider = "github" | "google";
type OAuthIdentity = {
  providerAccountId: string;
  login: string;
  name: string;
  email: string;
  emailVerified: boolean;
  avatarUrl: string | null;
};

function oauthProviderLabel(provider: OAuthProvider) {
  return provider === "google" ? "Google" : "GitHub";
}

export async function completeOAuthLogin(
  request: FastifyRequest,
  reply: FastifyReply,
  provider: OAuthProvider,
  identity: OAuthIdentity,
  linkUserId: string | undefined
) {
  const label = oauthProviderLabel(provider);
  let user;
  let event: "oauth_login" | "oauth_register" | "oauth_link" = "oauth_login";

  if (linkUserId) {
    const session = await findSession(request);
    if (!session || session.user.id !== linkUserId) {
      await recordAuthEvent(request, {
        event: "oauth_error",
        success: false,
        metadata: { provider, reason: "link_session_expired" }
      });
      return redirectOAuth(reply, provider, "error", "登录已过期，请重新登录后再绑定。");
    }

    const existingLink = await prisma.oAuthAccount.findUnique({
      where: {
        provider_providerAccountId: {
          provider,
          providerAccountId: identity.providerAccountId
        }
      }
    });
    if (existingLink && existingLink.userId !== session.user.id) {
      await recordAuthEvent(request, {
        event: "oauth_error",
        success: false,
        userId: session.user.id,
        email: session.user.email,
        metadata: { provider, reason: `${provider}_already_linked` }
      });
      return redirectOAuth(reply, provider, "error", `该 ${label} 账号已经绑定其他 CAI 账号。`);
    }

    if (existingLink) {
      await prisma.oAuthAccount.update({
        where: { id: existingLink.id },
        data: {
          login: identity.login,
          email: identity.email,
          avatarUrl: identity.avatarUrl
        }
      });
    } else {
      await prisma.oAuthAccount.create({
        data: {
          userId: session.user.id,
          provider,
          providerAccountId: identity.providerAccountId,
          login: identity.login,
          email: identity.email,
          avatarUrl: identity.avatarUrl
        }
      });
    }

    await recordAuthEvent(request, {
      event: "oauth_link",
      success: true,
      userId: session.user.id,
      email: session.user.email,
      metadata: { provider, login: identity.login }
    });
    return redirectOAuth(reply, provider, "success", undefined, "link");
  }

  const linked = await prisma.oAuthAccount.findUnique({
    where: {
      provider_providerAccountId: {
        provider,
        providerAccountId: identity.providerAccountId
      }
    },
    include: { user: true }
  });

  if (linked) {
    user = await prisma.user.update({
      where: { id: linked.userId },
      data: { lastLoginAt: new Date() }
    });
    await prisma.oAuthAccount.update({
      where: { id: linked.id },
      data: {
        login: identity.login,
        email: identity.email,
        avatarUrl: identity.avatarUrl
      }
    });
  } else {
    const existingUser = await prisma.user.findUnique({
      where: { email: identity.email }
    });

    if (existingUser && !existingUser.emailVerified) {
      await recordAuthEvent(request, {
        event: "oauth_error",
        success: false,
        userId: existingUser.id,
        email: existingUser.email,
        metadata: { provider, reason: "local_email_unverified" }
      });
      return redirectOAuth(
        reply,
        provider,
        "error",
        `该邮箱已有账号但尚未验证，请先用邮箱密码登录，再在账户中绑定 ${label}。`
      );
    }

    if (existingUser) {
      user = await prisma.user.update({
        where: { id: existingUser.id },
        data: { lastLoginAt: new Date() }
      });
      event = "oauth_link";
    } else {
      user = await prisma.user.create({
        data: {
          email: identity.email,
          name: identity.name,
          emailVerified: true,
          emailVerifiedAt: new Date(),
          lastLoginAt: new Date()
        }
      });
      event = "oauth_register";
    }

    await prisma.oAuthAccount.create({
      data: {
        userId: user.id,
        provider,
        providerAccountId: identity.providerAccountId,
        login: identity.login,
        email: identity.email,
        avatarUrl: identity.avatarUrl
      }
    });
  }

  await createSession(request, reply, user, true);
  await recordAuthEvent(request, {
    event,
    success: true,
    userId: user.id,
    email: user.email,
    metadata: { provider, login: identity.login }
  });
  return redirectOAuth(reply, provider, "success");
}

export async function unlinkOAuthProvider(
  request: FastifyRequest,
  reply: FastifyReply,
  provider: OAuthProvider,
  label: string
) {
  const session = await requireSession(request, reply);
  if (!session) return;

  const linked = await prisma.oAuthAccount.findFirst({
    where: { userId: session.user.id, provider }
  });
  if (!linked) {
    return reply.code(404).send({ error: `尚未绑定 ${label}。` });
  }

  if (!session.user.passwordHash) {
    const otherLinks = await prisma.oAuthAccount.count({
      where: { userId: session.user.id, provider: { not: provider } }
    });
    if (otherLinks === 0) {
      return reply.code(409).send({
        error: `这是当前账号唯一的登录方式。请先通过“忘记密码”设置本地密码，再解绑 ${label}。`
      });
    }
  }

  await prisma.oAuthAccount.delete({ where: { id: linked.id } });
  await recordAuthEvent(request, {
    event: "oauth_unlink",
    success: true,
    userId: session.user.id,
    email: session.user.email,
    metadata: { provider }
  });
  return reply.code(204).send();
}

export function redirectOAuth(
  reply: FastifyReply,
  provider: OAuthProvider,
  status: "success" | "error",
  message?: string,
  action?: "link"
) {
  const url = new URL(env.APP_PUBLIC_URL);
  url.searchParams.set("oauth", provider);
  url.searchParams.set("status", status);
  if (message) url.searchParams.set("message", message);
  if (action) url.searchParams.set("action", action);
  return reply.redirect(url.toString());
}

export async function issueVerificationEmail(
  user: { id: string; email: string | null; name: string | null },
  logger?: FastifyBaseLogger,
  waitForSend = true
) {
  if (!user.email) return { sent: false, token: undefined };
  const token = await createAuthToken(user.id, "email_verify", EMAIL_VERIFICATION_TTL_MS);
  const sending = enqueueEmail({ kind: "verify", email: user.email, name: user.name, token }, logger)
    .then(() => mailConfigured())
    .catch(() => false);
  if (!waitForSend) {
    void sending;
    return { sent: mailConfigured(), token };
  }
  return { sent: await sending, token };
}

export function devTokensEnabled() {
  return env.AUTH_DEV_EXPOSE_TOKENS && env.NODE_ENV !== "production";
}

export function devTokenPayload(token: string | undefined) {
  return devTokensEnabled() && token ? { devToken: token } : {};
}

export async function createSession(
  request: FastifyRequest,
  reply: FastifyReply,
  user: { id: string; name: string | null; email: string | null; emailVerified?: boolean },
  rememberMe: boolean
) {
  const token = randomToken();
  const userAgent = request.headers["user-agent"];
  await prisma.userSession.create({
    data: {
      userId: user.id,
      tokenHash: hashToken(token),
      expiresAt: new Date(Date.now() + sessionDays(rememberMe) * 24 * 60 * 60 * 1000),
      ipAddress: request.ip.slice(0, 64),
      userAgent: (Array.isArray(userAgent) ? userAgent[0] : userAgent)?.slice(0, 255) ?? null
    }
  });
  setSessionCookie(reply, token, rememberMe);
}

export async function requireSession(request: FastifyRequest, reply: FastifyReply) {
  const session = await findSession(request);
  if (!session) {
    clearSessionCookie(reply);
    reply.code(401).send({ error: "请先登录。" });
    return null;
  }
  return session;
}

export async function hashPassword(password: string) {
  const salt = randomBytes(16).toString("hex");
  const derived = (await scrypt(password, salt, 64)) as Buffer;
  return `${salt}:${derived.toString("hex")}`;
}

export async function verifyPassword(password: string, stored: string) {
  const [salt, expectedHex] = stored.split(":");
  if (!salt || !expectedHex) return false;
  const actual = (await scrypt(password, salt, 64)) as Buffer;
  const expected = Buffer.from(expectedHex, "hex");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export function checkPassword(password: string, email?: string | null) {
  if (password.length < 10) return "密码至少需要 10 位。";
  if (new Set(password).size < 4) return "密码过于简单，请使用更多不同字符。";
  const lowered = password.toLowerCase();
  if (weakPasswords.has(lowered)) return "密码过于常见，请换一个更安全的密码。";
  if (email) {
    const localPart = email.split("@")[0]?.toLowerCase();
    if (localPart && localPart.length >= 3 && lowered.includes(localPart)) {
      return "密码不能包含邮箱地址。";
    }
  }
  return "";
}

export function publicUser(user: {
  id: string;
  name: string | null;
  email: string | null;
  emailVerified?: boolean;
  passwordHash?: string | null;
}) {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    emailVerified: Boolean(user.emailVerified),
    hasPassword: Boolean(user.passwordHash)
  };
}

export async function mergeGuestWorkspace(rawGuestId: string | string[] | undefined, userId: string) {
  const guestId = (Array.isArray(rawGuestId) ? rawGuestId[0] : rawGuestId)?.trim();
  if (!guestId || guestId === userId) return;

  const guest = await prisma.user.findUnique({
    where: { id: guestId },
    select: { email: true }
  });
  if (!guest || guest.email) return;

  await prisma.$transaction([
    prisma.conversation.updateMany({ where: { userId: guestId }, data: { userId } }),
    prisma.conversationGroup.updateMany({ where: { userId: guestId }, data: { userId } }),
    prisma.promptTemplate.updateMany({ where: { userId: guestId }, data: { userId } }),
    prisma.attachment.updateMany({ where: { userId: guestId }, data: { userId } }),
    prisma.knowledgeBase.updateMany({ where: { userId: guestId }, data: { userId } }),
    prisma.knowledgeDocument.updateMany({ where: { userId: guestId }, data: { userId } })
  ]);
}
