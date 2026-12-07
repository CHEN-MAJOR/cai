import type { FastifyBaseLogger, FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { randomBytes, scrypt as scryptCallback, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { z } from "zod";
import { env } from "../../config/env.js";
import {
  clearSessionCookie,
  cookieSecure,
  EMAIL_VERIFICATION_TTL_MS,
  ensureCsrfToken,
  findSession,
  hashToken,
  lockRemainingSeconds,
  PASSWORD_RESET_TTL_MS,
  randomToken,
  safeEqual,
  sessionDays,
  sessionTokenFromRequest,
  setSessionCookie
} from "../../lib/auth.js";
import {
  exchangeGithubCode,
  fetchGithubIdentity,
  githubAuthorizeUrl,
  githubOAuthConfigured
} from "../../lib/github-oauth.js";
import {
  exchangeGoogleCode,
  fetchGoogleIdentity,
  googleAuthorizeUrl,
  googleOAuthConfigured
} from "../../lib/google-oauth.js";
import { resolveUser } from "../../lib/identity.js";
import { enqueueEmail } from "../../lib/jobs.js";
import { mailConfigured } from "../../lib/mailer.js";
import { deleteStoredFiles } from "../../lib/object-storage.js";
import { prisma } from "../../lib/prisma.js";
import { recordAuthEvent } from "./auth-audit.js";
import { consumeAuthToken, createAuthToken } from "./auth-tokens.js";

const scrypt = promisify(scryptCallback);

const emailSchema = z.string().trim().email().max(191).transform((value) => value.toLowerCase());
const passwordSchema = z.string().min(10).max(128);
const registerSchema = z.object({
  email: emailSchema,
  password: passwordSchema,
  name: z.string().trim().min(1).max(80).optional(),
  rememberMe: z.boolean().optional()
});
const loginSchema = z.object({
  email: emailSchema,
  password: z.string().min(1).max(128),
  rememberMe: z.boolean().optional()
});
const changePasswordSchema = z.object({
  currentPassword: z.string().min(1).max(128).optional(),
  newPassword: passwordSchema
});
const forgotPasswordSchema = z.object({ email: emailSchema });
const resetPasswordSchema = z.object({
  token: z.string().trim().min(20).max(256),
  newPassword: passwordSchema
});
const tokenSchema = z.object({ token: z.string().trim().min(20).max(256) });
const deleteAccountSchema = z.object({
  password: z.string().min(1).max(128),
  confirmation: z.literal("DELETE")
});
const oauthCallbackQuery = z.object({
  code: z.string().max(500).optional(),
  state: z.string().max(200).optional(),
  error: z.string().max(200).optional(),
  error_description: z.string().max(500).optional()
});
const oauthStartQuery = z.object({
  mode: z.enum(["login", "link"]).optional()
});

const OAUTH_STATE_COOKIE = "cai_oauth_state";
const OAUTH_LINK_COOKIE = "cai_oauth_link";
const OAUTH_STATE_PATH = "/api/auth/oauth";

const registerLimit = env.NODE_ENV === "test" ? 1_000 : 5;
const loginLimit = env.NODE_ENV === "test" ? 1_000 : 10;
const passwordLimit = env.NODE_ENV === "test" ? 1_000 : 10;
const forgotLimit = env.NODE_ENV === "test" ? 1_000 : 5;
const verifyLimit = env.NODE_ENV === "test" ? 1_000 : 10;
const accountDataLimit = env.NODE_ENV === "test" ? 1_000 : 3;
const oauthLimit = env.NODE_ENV === "test" ? 1_000 : 20;

const weakPasswords = new Set([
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
const dummyPasswordHash = hashPassword(randomToken());

export async function authRoutes(app: FastifyInstance) {
  app.post(
    "/auth/register",
    { config: { rateLimit: { max: registerLimit, timeWindow: "1 minute" } } },
    async (request, reply) => {
      const parsed = registerSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: "请输入有效邮箱，密码至少需要 10 位。" });
      }
      const passwordError = checkPassword(parsed.data.password, parsed.data.email);
      if (passwordError) return reply.code(400).send({ error: passwordError });

      if (await prisma.user.findUnique({ where: { email: parsed.data.email } })) {
        await recordAuthEvent(request, {
          event: "register",
          success: false,
          email: parsed.data.email,
          metadata: { reason: "email_exists" }
        });
        return reply.code(409).send({ error: "该邮箱已经注册。" });
      }

      const user = await prisma.user.create({
        data: {
          email: parsed.data.email,
          name: parsed.data.name || parsed.data.email.split("@")[0],
          passwordHash: await hashPassword(parsed.data.password)
        }
      });
      await mergeGuestWorkspace(request.headers["x-user-id"], user.id);
      await createSession(request, reply, user, parsed.data.rememberMe ?? true);
      await recordAuthEvent(request, {
        event: "register",
        success: true,
        userId: user.id,
        email: user.email
      });

      const verification = await issueVerificationEmail(user, request.log, false);
      return reply.code(201).send({
        user: publicUser(user),
        authenticated: true,
        emailSent: verification.sent,
        ...devTokenPayload(verification.token)
      });
    }
  );

  app.post(
    "/auth/login",
    { config: { rateLimit: { max: loginLimit, timeWindow: "1 minute" } } },
    async (request, reply) => {
      const parsed = loginSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: "邮箱或密码格式无效。" });
      }

      const user = await prisma.user.findUnique({ where: { email: parsed.data.email } });
      const remaining = lockRemainingSeconds(user?.lockedUntil ?? null);
      if (user && remaining > 0) {
        await recordAuthEvent(request, {
          event: "login_locked",
          success: false,
          userId: user.id,
          email: user.email,
          metadata: { retryAfterSeconds: remaining }
        });
        reply.header("retry-after", String(remaining));
        return reply.code(429).send({ error: "登录尝试次数过多，请稍后再试。" });
      }

      const valid = user?.passwordHash
        ? await verifyPassword(parsed.data.password, user.passwordHash)
        : await verifyPassword(parsed.data.password, await dummyPasswordHash);

      if (!user || !valid) {
        if (user) {
          const attempts = user.failedLoginAttempts + 1;
          const shouldLock = attempts >= env.AUTH_MAX_FAILED_ATTEMPTS;
          await prisma.user.update({
            where: { id: user.id },
            data: {
              failedLoginAttempts: shouldLock ? 0 : attempts,
              lockedUntil: shouldLock
                ? new Date(Date.now() + env.AUTH_LOCK_MINUTES * 60 * 1000)
                : user.lockedUntil
            }
          });
          await recordAuthEvent(request, {
            event: shouldLock ? "login_locked" : "login_failed",
            success: false,
            userId: user.id,
            email: user.email,
            metadata: { attempts, locked: shouldLock }
          });
          if (shouldLock) {
            reply.header("retry-after", String(env.AUTH_LOCK_MINUTES * 60));
            return reply.code(429).send({ error: "登录尝试次数过多，请稍后再试。" });
          }
        } else {
          await recordAuthEvent(request, {
            event: "login_failed",
            success: false,
            email: parsed.data.email,
            metadata: { reason: "invalid_credentials" }
          });
        }
        return reply.code(401).send({ error: "邮箱或密码不正确。" });
      }

      const updated = await prisma.user.update({
        where: { id: user.id },
        data: {
          failedLoginAttempts: 0,
          lockedUntil: null,
          lastLoginAt: new Date()
        }
      });
      await mergeGuestWorkspace(request.headers["x-user-id"], user.id);
      await createSession(request, reply, updated, parsed.data.rememberMe ?? true);
      await recordAuthEvent(request, {
        event: "login_success",
        success: true,
        userId: user.id,
        email: user.email
      });

      return { user: publicUser(updated), authenticated: true };
    }
  );

  app.get("/auth/me", async (request, reply) => {
    const csrfToken = ensureCsrfToken(request, reply);
    const session = await findSession(request);
    if (session) {
      if (session.source === "bearer") {
        const bearerToken = request.headers.authorization?.slice(7).trim();
        if (bearerToken) setSessionCookie(reply, bearerToken, true);
      }
      return { user: publicUser(session.user), authenticated: true, csrfToken };
    }

    if (sessionTokenFromRequest(request)) {
      clearSessionCookie(reply);
      return reply.code(401).send({ error: "登录已过期，请重新登录。" });
    }

    const guest = await resolveUser(request);
    return { user: publicUser(guest), authenticated: false, csrfToken };
  });

  app.get("/auth/csrf", async (request, reply) => {
    return { csrfToken: ensureCsrfToken(request, reply) };
  });

  app.get("/auth/providers", async () => ({
    github: githubOAuthConfigured(),
    google: googleOAuthConfigured()
  }));

  app.get("/auth/oauth/accounts", async (request, reply) => {
    const session = await requireSession(request, reply);
    if (!session) return;
    const accounts = await prisma.oAuthAccount.findMany({
      where: { userId: session.user.id },
      orderBy: { createdAt: "asc" },
      select: {
        provider: true,
        login: true,
        email: true,
        avatarUrl: true,
        createdAt: true
      }
    });
    return {
      accounts: accounts.map((account) => ({
        ...account,
        createdAt: account.createdAt.toISOString()
      }))
    };
  });

  app.delete("/auth/oauth/github", async (request, reply) => {
    return unlinkOAuthProvider(request, reply, "github", "GitHub");
  });

  app.delete("/auth/oauth/google", async (request, reply) => {
    return unlinkOAuthProvider(request, reply, "google", "Google");
  });

  app.get(
    "/auth/oauth/github/start",
    { config: { rateLimit: { max: oauthLimit, timeWindow: "1 minute" } } },
    async (request, reply) => {
      if (!githubOAuthConfigured()) {
        return reply.code(503).send({ error: "GitHub 登录尚未配置。" });
      }
      const parsed = oauthStartQuery.safeParse(request.query);
      const mode = parsed.success ? parsed.data.mode ?? "login" : "login";

      if (mode === "link") {
        const session = await findSession(request);
        if (!session) {
          return redirectOAuth(reply, "github", "error", "请先登录后再绑定 GitHub。");
        }
        reply.setCookie(OAUTH_LINK_COOKIE, session.user.id, {
          path: OAUTH_STATE_PATH,
          httpOnly: true,
          sameSite: "lax",
          secure: cookieSecure(),
          maxAge: 10 * 60
        });
      } else {
        reply.clearCookie(OAUTH_LINK_COOKIE, { path: OAUTH_STATE_PATH });
      }

      const state = randomToken(24);
      reply.setCookie(OAUTH_STATE_COOKIE, state, {
        path: OAUTH_STATE_PATH,
        httpOnly: true,
        sameSite: "lax",
        secure: cookieSecure(),
        maxAge: 10 * 60
      });
      return reply.redirect(githubAuthorizeUrl(state));
    }
  );

  app.get(
    "/auth/oauth/github/callback",
    { config: { rateLimit: { max: oauthLimit, timeWindow: "1 minute" } } },
    async (request, reply) => {
      if (!githubOAuthConfigured()) {
        return redirectOAuth(reply, "github", "error", "GitHub 登录尚未配置。");
      }

      const parsed = oauthCallbackQuery.safeParse(request.query);
      const stateCookie = request.cookies[OAUTH_STATE_COOKIE];
      const linkUserId = request.cookies[OAUTH_LINK_COOKIE];
      reply.clearCookie(OAUTH_STATE_COOKIE, { path: OAUTH_STATE_PATH });
      reply.clearCookie(OAUTH_LINK_COOKIE, { path: OAUTH_STATE_PATH });

      if (!parsed.success) {
        return redirectOAuth(reply, "github", "error", "GitHub 回调参数无效。");
      }
      if (parsed.data.error) {
        await recordAuthEvent(request, {
          event: "oauth_error",
          success: false,
          metadata: { provider: "github", reason: parsed.data.error }
        });
        return redirectOAuth(reply, "github", "error", "GitHub 授权已取消或失败。");
      }
      if (
        !parsed.data.code ||
        !parsed.data.state ||
        !stateCookie ||
        !safeEqual(stateCookie, parsed.data.state)
      ) {
        await recordAuthEvent(request, {
          event: "oauth_error",
          success: false,
          metadata: { provider: "github", reason: "state_invalid" }
        });
        return redirectOAuth(reply, "github", "error", "登录状态已过期，请确认访问域名与 OAuth 回调域名一致后重试。");
      }

      let identity: Awaited<ReturnType<typeof fetchGithubIdentity>>;
      try {
        const accessToken = await exchangeGithubCode(parsed.data.code);
        identity = await fetchGithubIdentity(accessToken);
      } catch (error) {
        request.log.warn({ err: error }, "github oauth exchange failed");
        await recordAuthEvent(request, {
          event: "oauth_error",
          success: false,
          metadata: { provider: "github", reason: "exchange_failed" }
        });
        return redirectOAuth(reply, "github", "error", "GitHub 登录失败，请稍后重试。");
      }

      if (!identity.email || !identity.emailVerified) {
        await recordAuthEvent(request, {
          event: "oauth_error",
          success: false,
          metadata: { provider: "github", reason: "email_unavailable" }
        });
        return redirectOAuth(reply, "github", "error", "GitHub 账号没有可用的验证邮箱。请在 GitHub 中设置公开邮箱，或为 GitHub App 开启 Email addresses 读取权限。");
      }

      return completeOAuthLogin(request, reply, "github", { ...identity, email: identity.email }, linkUserId);
    }
  );

  app.get(
    "/auth/oauth/google/start",
    { config: { rateLimit: { max: oauthLimit, timeWindow: "1 minute" } } },
    async (request, reply) => {
      if (!googleOAuthConfigured()) {
        return reply.code(503).send({ error: "Google 登录尚未配置。" });
      }
      const parsed = oauthStartQuery.safeParse(request.query);
      const mode = parsed.success ? parsed.data.mode ?? "login" : "login";

      if (mode === "link") {
        const session = await findSession(request);
        if (!session) {
          return redirectOAuth(reply, "google", "error", "请先登录后再绑定 Google。");
        }
        reply.setCookie(OAUTH_LINK_COOKIE, session.user.id, {
          path: OAUTH_STATE_PATH,
          httpOnly: true,
          sameSite: "lax",
          secure: cookieSecure(),
          maxAge: 10 * 60
        });
      } else {
        reply.clearCookie(OAUTH_LINK_COOKIE, { path: OAUTH_STATE_PATH });
      }

      const state = randomToken(24);
      reply.setCookie(OAUTH_STATE_COOKIE, state, {
        path: OAUTH_STATE_PATH,
        httpOnly: true,
        sameSite: "lax",
        secure: cookieSecure(),
        maxAge: 10 * 60
      });
      return reply.redirect(googleAuthorizeUrl(state));
    }
  );

  app.get(
    "/auth/oauth/google/callback",
    { config: { rateLimit: { max: oauthLimit, timeWindow: "1 minute" } } },
    async (request, reply) => {
      if (!googleOAuthConfigured()) {
        return redirectOAuth(reply, "google", "error", "Google 登录尚未配置。");
      }

      const parsed = oauthCallbackQuery.safeParse(request.query);
      const stateCookie = request.cookies[OAUTH_STATE_COOKIE];
      const linkUserId = request.cookies[OAUTH_LINK_COOKIE];
      reply.clearCookie(OAUTH_STATE_COOKIE, { path: OAUTH_STATE_PATH });
      reply.clearCookie(OAUTH_LINK_COOKIE, { path: OAUTH_STATE_PATH });

      if (!parsed.success) {
        return redirectOAuth(reply, "google", "error", "Google 回调参数无效。");
      }
      if (parsed.data.error) {
        await recordAuthEvent(request, {
          event: "oauth_error",
          success: false,
          metadata: { provider: "google", reason: parsed.data.error }
        });
        return redirectOAuth(reply, "google", "error", "Google 授权已取消或失败。");
      }
      if (
        !parsed.data.code ||
        !parsed.data.state ||
        !stateCookie ||
        !safeEqual(stateCookie, parsed.data.state)
      ) {
        await recordAuthEvent(request, {
          event: "oauth_error",
          success: false,
          metadata: { provider: "google", reason: "state_invalid" }
        });
        return redirectOAuth(reply, "google", "error", "登录状态已过期，请确认访问域名与 OAuth 回调域名一致后重试。");
      }

      let identity: Awaited<ReturnType<typeof fetchGoogleIdentity>>;
      try {
        const accessToken = await exchangeGoogleCode(parsed.data.code);
        identity = await fetchGoogleIdentity(accessToken);
      } catch (error) {
        request.log.warn({ err: error }, "google oauth exchange failed");
        await recordAuthEvent(request, {
          event: "oauth_error",
          success: false,
          metadata: { provider: "google", reason: "exchange_failed" }
        });
        return redirectOAuth(reply, "google", "error", "Google 登录失败，请稍后重试。");
      }

      if (!identity.email || !identity.emailVerified) {
        await recordAuthEvent(request, {
          event: "oauth_error",
          success: false,
          metadata: { provider: "google", reason: "email_unavailable" }
        });
        return redirectOAuth(reply, "google", "error", "Google 账号没有可用的验证邮箱。");
      }

      return completeOAuthLogin(request, reply, "google", { ...identity, email: identity.email }, linkUserId);
    }
  );

  app.patch(
    "/auth/password",
    { config: { rateLimit: { max: passwordLimit, timeWindow: "1 minute" } } },
    async (request, reply) => {
      const session = await requireSession(request, reply);
      if (!session) return;

      const body = changePasswordSchema.safeParse(request.body);
      if (!body.success) {
        return reply.code(400).send({ error: "新密码至少需要 10 位。" });
      }
      const passwordError = checkPassword(body.data.newPassword, session.user.email);
      if (passwordError) return reply.code(400).send({ error: passwordError });

      if (session.user.passwordHash) {
        if (
          !body.data.currentPassword ||
          !(await verifyPassword(body.data.currentPassword, session.user.passwordHash))
        ) {
          await recordAuthEvent(request, {
            event: "password_change",
            success: false,
            userId: session.user.id,
            email: session.user.email,
            metadata: { reason: "wrong_current_password" }
          });
          return reply.code(401).send({ error: "当前密码不正确。" });
        }
        if (body.data.currentPassword === body.data.newPassword) {
          return reply.code(400).send({ error: "新密码不能与当前密码相同。" });
        }
      }

      const passwordHash = await hashPassword(body.data.newPassword);
      const updated = await prisma.$transaction(async (tx) => {
        const user = await tx.user.update({
          where: { id: session.user.id },
          data: {
            passwordHash,
            failedLoginAttempts: 0,
            lockedUntil: null
          }
        });
        await tx.userSession.deleteMany({ where: { userId: user.id } });
        return user;
      });

      await createSession(request, reply, updated, true);
      await recordAuthEvent(request, {
        event: "password_change",
        success: true,
        userId: updated.id,
        email: updated.email
      });
      return { user: publicUser(updated), authenticated: true };
    }
  );

  app.post(
    "/auth/password/forgot",
    { config: { rateLimit: { max: forgotLimit, timeWindow: "1 minute" } } },
    async (request, reply) => {
      const parsed = forgotPasswordSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: "请输入有效邮箱。" });
      }

      const user = await prisma.user.findUnique({ where: { email: parsed.data.email } });
      let devToken: string | undefined;
      if (user) {
        const token = await createAuthToken(user.id, "password_reset", PASSWORD_RESET_TTL_MS);
        devToken = token;
        await enqueueEmail(
          { kind: "reset", email: user.email!, name: user.name, token },
          request.log
        ).catch(() => undefined);
      }
      await recordAuthEvent(request, {
        event: "password_reset_request",
        success: Boolean(user),
        userId: user?.id,
        email: parsed.data.email
      });

      // Always return the same response to avoid disclosing whether the email exists.
      return {
        ok: true,
        ...devTokenPayload(devToken)
      };
    }
  );

  app.post(
    "/auth/password/reset",
    { config: { rateLimit: { max: verifyLimit, timeWindow: "1 minute" } } },
    async (request, reply) => {
      const parsed = resetPasswordSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: "链接无效或新密码不符合要求。" });
      }
      const passwordError = checkPassword(parsed.data.newPassword);
      if (passwordError) return reply.code(400).send({ error: passwordError });

      const user = await consumeAuthToken(parsed.data.token, "password_reset");
      if (!user) {
        return reply.code(400).send({ error: "链接无效或已过期，请重新申请。" });
      }

      const passwordHash = await hashPassword(parsed.data.newPassword);
      await prisma.$transaction([
        prisma.user.update({
          where: { id: user.id },
          data: {
            passwordHash,
            failedLoginAttempts: 0,
            lockedUntil: null
          }
        }),
        prisma.userSession.deleteMany({ where: { userId: user.id } })
      ]);
      clearSessionCookie(reply);
      await recordAuthEvent(request, {
        event: "password_reset",
        success: true,
        userId: user.id,
        email: user.email
      });
      return reply.code(204).send();
    }
  );

  app.post(
    "/auth/email/verification",
    { config: { rateLimit: { max: forgotLimit, timeWindow: "1 minute" } } },
    async (request, reply) => {
      const session = await requireSession(request, reply);
      if (!session) return;
      if (session.user.emailVerified) {
        return { sent: false, alreadyVerified: true };
      }
      if (!session.user.email) {
        return reply.code(400).send({ error: "当前账号没有邮箱。" });
      }

      const result = await issueVerificationEmail(session.user, request.log);
      await recordAuthEvent(request, {
        event: "email_verify_request",
        success: result.sent || Boolean(result.token),
        userId: session.user.id,
        email: session.user.email,
        metadata: { mailConfigured: mailConfigured() }
      });
      if (!result.sent && !devTokensEnabled()) {
        return reply.code(503).send({ error: "邮件服务未配置，请联系管理员。" });
      }
      return { sent: result.sent, ...devTokenPayload(result.token) };
    }
  );

  app.post(
    "/auth/email/verify",
    { config: { rateLimit: { max: verifyLimit, timeWindow: "1 minute" } } },
    async (request, reply) => {
      const parsed = tokenSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: "链接无效或已过期。" });
      }
      const user = await consumeAuthToken(parsed.data.token, "email_verify");
      if (!user) {
        return reply.code(400).send({ error: "链接无效或已过期。" });
      }
      const updated = await prisma.user.update({
        where: { id: user.id },
        data: { emailVerified: true, emailVerifiedAt: new Date() }
      });
      await recordAuthEvent(request, {
        event: "email_verified",
        success: true,
        userId: updated.id,
        email: updated.email
      });
      return { verified: true, user: publicUser(updated) };
    }
  );

  app.get("/auth/sessions", async (request, reply) => {
    const session = await requireSession(request, reply);
    if (!session) return;
    const sessions = await prisma.userSession.findMany({
      where: { userId: session.user.id, expiresAt: { gt: new Date() } },
      orderBy: { lastUsedAt: "desc" },
      select: {
        id: true,
        createdAt: true,
        lastUsedAt: true,
        expiresAt: true,
        ipAddress: true,
        userAgent: true
      }
    });
    return {
      sessions: sessions.map((item) => ({
        ...item,
        current: item.id === session.id
      }))
    };
  });

  app.delete("/auth/sessions/:id", async (request, reply) => {
    const session = await requireSession(request, reply);
    if (!session) return;
    const id = z.string().min(1).max(191).safeParse((request.params as { id?: string }).id);
    if (!id.success) return reply.code(400).send({ error: "会话参数无效。" });

    const removed = await prisma.userSession.deleteMany({
      where: { id: id.data, userId: session.user.id }
    });
    if (removed.count === 0) return reply.code(404).send({ error: "会话不存在。" });
    if (id.data === session.id) clearSessionCookie(reply);
    await recordAuthEvent(request, {
      event: "session_revoked",
      success: true,
      userId: session.user.id,
      email: session.user.email,
      metadata: { current: id.data === session.id }
    });
    return reply.code(204).send();
  });

  app.delete("/auth/sessions", async (request, reply) => {
    const session = await requireSession(request, reply);
    if (!session) return;
    await prisma.userSession.deleteMany({ where: { userId: session.user.id } });
    clearSessionCookie(reply);
    await recordAuthEvent(request, {
      event: "logout_all",
      success: true,
      userId: session.user.id,
      email: session.user.email
    });
    return reply.code(204).send();
  });

  app.delete("/auth/session", async (request, reply) => {
    const session = await findSession(request);
    if (session) {
      await prisma.userSession.deleteMany({ where: { id: session.id } });
      await recordAuthEvent(request, {
        event: "logout",
        success: true,
        userId: session.user.id,
        email: session.user.email
      });
    }
    clearSessionCookie(reply);
    return reply.code(204).send();
  });

  app.get("/auth/audit", async (request, reply) => {
    const session = await requireSession(request, reply);
    if (!session) return;
    const logs = await prisma.authAuditLog.findMany({
      where: { userId: session.user.id },
      orderBy: { createdAt: "desc" },
      take: 30,
      select: {
        id: true,
        event: true,
        success: true,
        ipAddress: true,
        userAgent: true,
        createdAt: true
      }
    });
    return { logs };
  });

  app.get(
    "/auth/export",
    { config: { rateLimit: { max: accountDataLimit, timeWindow: "1 minute" } } },
    async (request, reply) => {
      const session = await requireSession(request, reply);
      if (!session) return;

      const [conversations, groups, prompts, knowledgeBases, auditLogs, oauthAccounts] = await Promise.all([
        prisma.conversation.findMany({
          where: { userId: session.user.id },
          orderBy: { createdAt: "asc" },
          include: {
            messages: {
              orderBy: { createdAt: "asc" },
              include: { attachments: true }
            }
          }
        }),
        prisma.conversationGroup.findMany({
          where: { userId: session.user.id },
          orderBy: { sortOrder: "asc" }
        }),
        prisma.promptTemplate.findMany({
          where: { userId: session.user.id },
          orderBy: { createdAt: "asc" }
        }),
        prisma.knowledgeBase.findMany({
          where: { userId: session.user.id },
          orderBy: { createdAt: "asc" },
          include: {
            documents: {
              orderBy: { createdAt: "asc" },
              select: {
                id: true,
                name: true,
                mimeType: true,
                size: true,
                status: true,
                extractedText: true,
                createdAt: true,
                updatedAt: true
              }
            }
          }
        }),
        prisma.authAuditLog.findMany({
          where: { userId: session.user.id },
          orderBy: { createdAt: "desc" },
          take: 500,
          select: {
            event: true,
            success: true,
            ipAddress: true,
            userAgent: true,
            createdAt: true
          }
        }),
        prisma.oAuthAccount.findMany({
          where: { userId: session.user.id },
          orderBy: { createdAt: "asc" },
          select: {
            provider: true,
            login: true,
            email: true,
            createdAt: true
          }
        })
      ]);

      const exportedAt = new Date();
      const filename = `cai-export-${exportedAt.toISOString().replace(/[:.]/g, "-")}.json`;
      reply.header("content-disposition", `attachment; filename="${filename}"`);
      reply.type("application/json; charset=utf-8");

      await recordAuthEvent(request, {
        event: "data_export",
        success: true,
        userId: session.user.id,
        email: session.user.email
      });

      return {
        format: "cai-export",
        version: 1,
        exportedAt: exportedAt.toISOString(),
        user: {
          id: session.user.id,
          name: session.user.name,
          email: session.user.email,
          emailVerified: session.user.emailVerified,
          createdAt: session.user.createdAt
        },
        groups,
        prompts,
        conversations: conversations.map((conversation) => ({
          id: conversation.id,
          title: conversation.title,
          isFavorite: conversation.isFavorite,
          isArchived: conversation.isArchived,
          groupId: conversation.groupId,
          aiProvider: conversation.aiProvider,
          aiModel: conversation.aiModel,
          knowledgeBaseId: conversation.knowledgeBaseId,
          createdAt: conversation.createdAt,
          updatedAt: conversation.updatedAt,
          messages: conversation.messages.map((message) => ({
            id: message.id,
            role: message.role,
            content: message.content,
            reasoningContent: message.reasoningContent,
            aiProvider: message.aiProvider,
            aiModel: message.aiModel,
            promptTokens: message.promptTokens,
            completionTokens: message.completionTokens,
            totalTokens: message.totalTokens,
            citations: message.citations,
            webCitations: message.webCitations,
            toolCalls: message.toolCalls,
            parentMessageId: message.parentMessageId,
            variantIndex: message.variantIndex,
            createdAt: message.createdAt,
            attachments: message.attachments.map((file) => ({
              name: file.name,
              mimeType: file.mimeType,
              size: file.size,
              createdAt: file.createdAt
            }))
          }))
        })),
        knowledgeBases: knowledgeBases.map((base) => ({
          id: base.id,
          name: base.name,
          description: base.description,
          createdAt: base.createdAt,
          updatedAt: base.updatedAt,
          documents: base.documents
        })),
        auditLogs,
        oauthAccounts
      };
    }
  );

  app.delete(
    "/auth/account",
    { config: { rateLimit: { max: accountDataLimit, timeWindow: "1 minute" } } },
    async (request, reply) => {
      const session = await requireSession(request, reply);
      if (!session) return;

      const body = deleteAccountSchema.safeParse(request.body);
      if (!body.success) {
        return reply.code(400).send({ error: "请输入当前密码并输入 DELETE 确认。" });
      }
      if (
        !session.user.passwordHash ||
        !(await verifyPassword(body.data.password, session.user.passwordHash))
      ) {
        await recordAuthEvent(request, {
          event: "account_deleted",
          success: false,
          userId: session.user.id,
          email: session.user.email,
          metadata: { reason: "wrong_password" }
        });
        return reply.code(401).send({ error: "当前密码不正确。" });
      }

      const files = await prisma.$transaction(async (tx) => {
        const [attachments, documents] = await Promise.all([
          tx.attachment.findMany({
            where: { userId: session.user.id },
            select: { storagePath: true }
          }),
          tx.knowledgeDocument.findMany({
            where: { userId: session.user.id },
            select: { storagePath: true }
          })
        ]);

        await tx.conversation.deleteMany({ where: { userId: session.user.id } });
        await tx.conversationGroup.deleteMany({ where: { userId: session.user.id } });
        await tx.promptTemplate.deleteMany({ where: { userId: session.user.id } });
        await tx.knowledgeBase.deleteMany({ where: { userId: session.user.id } });
        await tx.authAuditLog.deleteMany({ where: { userId: session.user.id } });
        await tx.user.delete({ where: { id: session.user.id } });

        return [...attachments, ...documents]
          .map((item) => item.storagePath)
          .filter((path): path is string => Boolean(path));
      });

      clearSessionCookie(reply);
      await deleteStoredFiles(files);
      await recordAuthEvent(request, {
        event: "account_deleted",
        success: true
      });
      return reply.code(204).send();
    }
  );
}

type OAuthProvider = "github" | "google";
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

async function completeOAuthLogin(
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

async function unlinkOAuthProvider(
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

function redirectOAuth(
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

async function issueVerificationEmail(
  user: { id: string; email: string | null; name: string | null },
  logger?: FastifyBaseLogger,
  waitForSend = true
) {
  if (!user.email) return { sent: false, token: undefined };
  const token = await createAuthToken(user.id, "email_verify", EMAIL_VERIFICATION_TTL_MS);
  const sending = enqueueEmail(
    { kind: "verify", email: user.email, name: user.name, token },
    logger
  )
    .then(() => mailConfigured())
    .catch(() => false);
  if (!waitForSend) {
    void sending;
    return { sent: mailConfigured(), token };
  }
  return { sent: await sending, token };
}

function devTokensEnabled() {
  return env.AUTH_DEV_EXPOSE_TOKENS && env.NODE_ENV !== "production";
}

function devTokenPayload(token: string | undefined) {
  return devTokensEnabled() && token ? { devToken: token } : {};
}

async function createSession(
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

async function requireSession(request: FastifyRequest, reply: FastifyReply) {
  const session = await findSession(request);
  if (!session) {
    clearSessionCookie(reply);
    reply.code(401).send({ error: "请先登录。" });
    return null;
  }
  return session;
}

async function hashPassword(password: string) {
  const salt = randomBytes(16).toString("hex");
  const derived = (await scrypt(password, salt, 64)) as Buffer;
  return `${salt}:${derived.toString("hex")}`;
}

async function verifyPassword(password: string, stored: string) {
  const [salt, expectedHex] = stored.split(":");
  if (!salt || !expectedHex) return false;
  const actual = (await scrypt(password, salt, 64)) as Buffer;
  const expected = Buffer.from(expectedHex, "hex");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function checkPassword(password: string, email?: string | null) {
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

function publicUser(user: {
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

async function mergeGuestWorkspace(rawGuestId: string | string[] | undefined, userId: string) {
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
