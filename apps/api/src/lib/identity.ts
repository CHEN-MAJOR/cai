import type { FastifyRequest } from "fastify";
import { prisma } from "./prisma.js";
import { findSession, sessionTokenFromRequest } from "./auth.js";
import { httpError } from "./http.js";

export const fallbackUserId = "local-workspace-user";

export async function resolveUser(request: FastifyRequest) {
  const session = await findSession(request);
  if (session) return session.user;

  // A presented but invalid session must not silently downgrade to a guest workspace.
  if (sessionTokenFromRequest(request)) {
    throw httpError(401, "登录已过期，请重新登录。");
  }

  const rawHeader = request.headers["x-user-id"];
  const userId = (Array.isArray(rawHeader) ? rawHeader[0] : rawHeader)?.trim() || fallbackUserId;
  const user = await prisma.user.upsert({
    where: { id: userId },
    update: {},
    create: { id: userId, name: "本地用户" }
  });
  // 不再自动认领无主会话，避免删除用户后遗留的数据被下一个访客看到。
  return user;
}
