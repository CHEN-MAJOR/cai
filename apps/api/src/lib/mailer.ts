import nodemailer, { type Transporter } from "nodemailer";
import { env } from "../config/env.js";
import { authLink } from "../lib/auth.js";

let transporter: Transporter | null = null;

export function mailConfigured() {
  return Boolean(env.SMTP_HOST);
}

function getTransporter() {
  if (!env.SMTP_HOST) return null;
  transporter ??= nodemailer.createTransport({
    host: env.SMTP_HOST,
    port: env.SMTP_PORT,
    secure: env.SMTP_SECURE,
    auth: env.SMTP_USER
      ? { user: env.SMTP_USER, pass: env.SMTP_PASS ?? "" }
      : undefined,
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 15_000
  });
  return transporter;
}

export async function sendMail(input: {
  to: string;
  subject: string;
  text: string;
  html: string;
}) {
  const client = getTransporter();
  if (!client) return { sent: false as const, reason: "SMTP 未配置" };
  await client.sendMail({
    from: env.MAIL_FROM || env.SMTP_USER || "CAI <no-reply@localhost>",
    to: input.to,
    subject: input.subject,
    text: input.text,
    html: input.html
  });
  return { sent: true as const };
}

export async function sendVerificationEmail(user: { email: string; name: string | null }, token: string) {
  const link = authLink("verify", token);
  return sendMail({
    to: user.email,
    subject: "验证你的 CAI 邮箱",
    text: `你好${user.name ? ` ${user.name}` : ""}，请在 24 小时内打开以下链接完成邮箱验证：\n${link}\n\n如果不是你本人操作，请忽略这封邮件。`,
    html: `<p>你好${escapeHtml(user.name ? ` ${user.name}` : "")}，</p>
<p>请在 24 小时内点击下面的链接完成 CAI 邮箱验证：</p>
<p><a href="${escapeHtml(link)}">${escapeHtml(link)}</a></p>
<p>如果不是你本人操作，请忽略这封邮件。</p>`
  });
}

export async function sendPasswordResetEmail(user: { email: string; name: string | null }, token: string) {
  const link = authLink("reset", token);
  return sendMail({
    to: user.email,
    subject: "重置你的 CAI 密码",
    text: `你好${user.name ? ` ${user.name}` : ""}，请在 1 小时内打开以下链接重置密码：\n${link}\n\n如果不是你本人操作，请立即修改密码并联系管理员。`,
    html: `<p>你好${escapeHtml(user.name ? ` ${user.name}` : "")}，</p>
<p>请在 1 小时内点击下面的链接重置 CAI 密码：</p>
<p><a href="${escapeHtml(link)}">${escapeHtml(link)}</a></p>
<p>如果不是你本人操作，请立即修改密码并联系管理员。</p>`
  });
}

function escapeHtml(value: string) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}
