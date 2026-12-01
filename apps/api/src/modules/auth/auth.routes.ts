import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { createHash, randomBytes, scrypt as scryptCallback, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { z } from "zod";
import { env } from "../../config/env.js";
import { resolveUser } from "../../lib/identity.js";
import { prisma } from "../../lib/prisma.js";

const scrypt = promisify(scryptCallback);
const credentialsSchema = z.object({
  email: z.string().trim().email().max(191).transform((value) => value.toLowerCase()),
  password: z.string().min(8).max(128),
  name: z.string().trim().min(1).max(80).optional(),
  rememberMe: z.boolean().optional()
});
const loginSchema = credentialsSchema.omit({ name: true });
const changePasswordSchema = z.object({
  currentPassword: z.string().min(8).max(128),
  newPassword: z.string().min(8).max(128)
});

const registerLimit = env.NODE_ENV === "test" ? 1_000 : 5;
const loginLimit = env.NODE_ENV === "test" ? 1_000 : 10;
const passwordLimit = env.NODE_ENV === "test" ? 1_000 : 10;

export async function authRoutes(app: FastifyInstance) {
  app.post(
    "/auth/register",
    { config: { rateLimit: { max: registerLimit, timeWindow: "1 minute" } } },
    async (request, reply) => {
      const parsed = credentialsSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: "请输入有效邮箱，密码至少需要 8 位。" });
      }
      if (await prisma.user.findUnique({ where: { email: parsed.data.email } })) {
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
      return reply.code(201).send(await createSession(user, parsed.data.rememberMe ?? true));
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
      if (!user?.passwordHash || !(await verifyPassword(parsed.data.password, user.passwordHash))) {
        return reply.code(401).send({ error: "邮箱或密码不正确。" });
      }
      await mergeGuestWorkspace(request.headers["x-user-id"], user.id);
      return createSession(user, parsed.data.rememberMe ?? true);
    }
  );

  app.get("/auth/me", async (request, reply) => {
    if (request.headers.authorization?.startsWith("Bearer ")) {
      const session = await findSession(request.headers.authorization);
      if (!session) {
        return reply.code(401).send({ error: "登录已过期，请重新登录。" });
      }
      return { user: publicUser(session.user) };
    }

    const user = await resolveUser(request);
    return { user: publicUser(user) };
  });

  app.patch(
    "/auth/password",
    { config: { rateLimit: { max: passwordLimit, timeWindow: "1 minute" } } },
    async (request, reply) => {
      const session = await requireSession(request, reply);
      if (!session) return;

      const body = changePasswordSchema.safeParse(request.body);
      if (!body.success) {
        return reply.code(400).send({ error: "新密码至少需要 8 位。" });
      }
      if (
        !session.user.passwordHash ||
        !(await verifyPassword(body.data.currentPassword, session.user.passwordHash))
      ) {
        return reply.code(401).send({ error: "当前密码不正确。" });
      }
      if (body.data.currentPassword === body.data.newPassword) {
        return reply.code(400).send({ error: "新密码不能与当前密码相同。" });
      }

      const passwordHash = await hashPassword(body.data.newPassword);
      await prisma.$transaction([
        prisma.user.update({
          where: { id: session.user.id },
          data: { passwordHash }
        }),
        prisma.userSession.deleteMany({ where: { userId: session.user.id } })
      ]);

      return createSession(session.user, true);
    }
  );

  app.delete("/auth/sessions", async (request, reply) => {
    const session = await requireSession(request, reply);
    if (!session) return;
    await prisma.userSession.deleteMany({ where: { userId: session.user.id } });
    return reply.code(204).send();
  });

  app.delete("/auth/session", async (request, reply) => {
    const token = request.headers.authorization?.replace(/^Bearer\s+/i, "");
    if (token) {
      await prisma.userSession.deleteMany({ where: { tokenHash: hashToken(token) } });
    }
    return reply.code(204).send();
  });
}

async function findSession(authorization: string | undefined) {
  if (!authorization?.startsWith("Bearer ")) return null;
  const token = authorization.slice(7).trim();
  if (!token) return null;

  return prisma.userSession.findFirst({
    where: {
      tokenHash: hashToken(token),
      expiresAt: { gt: new Date() }
    },
    include: { user: true }
  });
}

async function requireSession(request: FastifyRequest, reply: FastifyReply) {
  const session = await findSession(request.headers.authorization);
  if (!session) {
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

async function createSession(
  user: { id: string; name: string | null; email: string | null },
  rememberMe: boolean
) {
  const token = randomBytes(32).toString("base64url");
  const days = rememberMe ? 30 : 1;
  await prisma.userSession.create({
    data: {
      userId: user.id,
      tokenHash: hashToken(token),
      expiresAt: new Date(Date.now() + days * 24 * 60 * 60 * 1000)
    }
  });
  return { token, user: publicUser(user) };
}

function hashToken(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

function publicUser(user: { id: string; name: string | null; email: string | null }) {
  return { id: user.id, name: user.name, email: user.email };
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
