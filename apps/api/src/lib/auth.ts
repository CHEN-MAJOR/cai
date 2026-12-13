import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { FastifyReply, FastifyRequest } from "fastify";
import { env } from "../config/env.js";
import { prisma } from "./prisma.js";

export const SESSION_COOKIE = "cai_session";
export const CSRF_COOKIE = "cai_csrf";
export const CSRF_HEADER = "x-csrf-token";

const DAY_MS = 24 * 60 * 60 * 1000;
const SESSION_TOUCH_INTERVAL_MS = 5 * 60 * 1000;

export function hashToken(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

export function randomToken(bytes = 32) {
  return randomBytes(bytes).toString("base64url");
}

export function sessionDays(rememberMe: boolean) {
  return rememberMe ? env.AUTH_SESSION_DAYS : env.AUTH_SESSION_SHORT_DAYS;
}

export function cookieSecure() {
  return env.AUTH_COOKIE_SECURE ?? env.NODE_ENV === "production";
}

function baseCookieOptions() {
  return {
    path: "/",
    sameSite: "lax" as const,
    secure: cookieSecure()
  };
}

export function setSessionCookie(reply: FastifyReply, token: string, rememberMe: boolean) {
  reply.setCookie(SESSION_COOKIE, token, {
    ...baseCookieOptions(),
    httpOnly: true,
    maxAge: sessionDays(rememberMe) * 24 * 60 * 60
  });
}

export function clearSessionCookie(reply: FastifyReply) {
  reply.clearCookie(SESSION_COOKIE, {
    ...baseCookieOptions(),
    httpOnly: true
  });
}

export function setCsrfCookie(reply: FastifyReply, token: string) {
  reply.setCookie(CSRF_COOKIE, token, {
    ...baseCookieOptions(),
    httpOnly: false,
    maxAge: env.AUTH_SESSION_DAYS * 24 * 60 * 60
  });
}

export function ensureCsrfToken(request: FastifyRequest, reply: FastifyReply) {
  const existing = request.cookies[CSRF_COOKIE];
  if (existing) return existing;
  const token = randomToken();
  setCsrfCookie(reply, token);
  return token;
}

export function sessionTokenFromRequest(request: FastifyRequest) {
  const cookieToken = request.cookies[SESSION_COOKIE];
  if (cookieToken) return { token: cookieToken, source: "cookie" as const };

  const authorization = request.headers.authorization;
  if (authorization?.startsWith("Bearer ")) {
    const token = authorization.slice(7).trim();
    if (token) return { token, source: "bearer" as const };
  }
  return null;
}

export async function findSessionByToken(token: string) {
  return prisma.userSession.findFirst({
    where: {
      tokenHash: hashToken(token),
      expiresAt: { gt: new Date() }
    },
    include: { user: true }
  });
}

export async function findSession(request: FastifyRequest) {
  const candidates: Array<{ token: string; source: "cookie" | "bearer" }> = [];
  const cookieToken = request.cookies[SESSION_COOKIE];
  if (cookieToken) candidates.push({ token: cookieToken, source: "cookie" });

  const authorization = request.headers.authorization;
  if (authorization?.startsWith("Bearer ")) {
    const bearerToken = authorization.slice(7).trim();
    if (bearerToken) candidates.push({ token: bearerToken, source: "bearer" });
  }

  for (const candidate of candidates) {
    const session = await findSessionByToken(candidate.token);
    if (!session) continue;

    if (Date.now() - session.lastUsedAt.getTime() > SESSION_TOUCH_INTERVAL_MS) {
      await prisma.userSession
        .update({
          where: { id: session.id },
          data: { lastUsedAt: new Date() }
        })
        .catch(() => undefined);
    }

    return { ...session, source: candidate.source };
  }

  return null;
}

export function csrfTokenIsValid(request: FastifyRequest) {
  const cookieToken = request.cookies[CSRF_COOKIE];
  const header = request.headers[CSRF_HEADER];
  const headerToken = Array.isArray(header) ? header[0] : header;
  if (!cookieToken || !headerToken) return false;
  return safeEqual(cookieToken, headerToken);
}

export function safeEqual(left: string, right: string) {
  const leftBuffer = Buffer.from(left);
  const rightBuffer = Buffer.from(right);
  return leftBuffer.length === rightBuffer.length && timingSafeEqual(leftBuffer, rightBuffer);
}

export function lockRemainingSeconds(lockedUntil: Date | null) {
  if (!lockedUntil) return 0;
  return Math.max(0, Math.ceil((lockedUntil.getTime() - Date.now()) / 1000));
}

export function authLink(path: "verify" | "reset", token: string) {
  const url = new URL(env.APP_PUBLIC_URL);
  url.searchParams.set(path, token);
  return url.toString();
}

export function tokenExpiry(ms: number) {
  return new Date(Date.now() + ms);
}

export const EMAIL_VERIFICATION_TTL_MS = 24 * 60 * 60 * 1000;
export const PASSWORD_RESET_TTL_MS = 60 * 60 * 1000;
export { DAY_MS };
