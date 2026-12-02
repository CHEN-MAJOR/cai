import type { FastifyRequest } from "fastify";
import { Prisma } from "@prisma/client";
import { prisma } from "../../lib/prisma.js";

export type AuthEvent =
  | "register"
  | "login_success"
  | "login_failed"
  | "login_locked"
  | "logout"
  | "logout_all"
  | "password_change"
  | "password_reset_request"
  | "password_reset"
  | "email_verify_request"
  | "email_verified"
  | "session_revoked"
  | "data_export"
  | "account_deleted"
  | "oauth_login"
  | "oauth_register"
  | "oauth_link"
  | "oauth_unlink"
  | "oauth_error";

export async function recordAuthEvent(
  request: FastifyRequest,
  input: {
    event: AuthEvent;
    success: boolean;
    userId?: string | null;
    email?: string | null;
    metadata?: Prisma.InputJsonValue;
  }
) {
  const userAgent = request.headers["user-agent"];
  try {
    await prisma.authAuditLog.create({
      data: {
        userId: input.userId ?? null,
        email: input.email?.slice(0, 191) ?? null,
        event: input.event,
        success: input.success,
        ipAddress: request.ip.slice(0, 64),
        userAgent: (Array.isArray(userAgent) ? userAgent[0] : userAgent)?.slice(0, 255) ?? null,
        metadata: input.metadata
      }
    });
  } catch (error) {
    request.log.warn({ err: error, event: input.event }, "failed to write auth audit log");
  }
}
