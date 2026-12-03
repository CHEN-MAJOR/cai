import { ProxyAgent } from "undici";
import { env } from "../config/env.js";

const GOOGLE_AUTHORIZE_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const GOOGLE_USERINFO_URL = "https://openidconnect.googleapis.com/v1/userinfo";

let proxyDispatcher: ProxyAgent | undefined;

export function googleOAuthConfigured() {
  return Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET);
}

export function googleRedirectUri() {
  if (env.GOOGLE_OAUTH_REDIRECT_URI) return env.GOOGLE_OAUTH_REDIRECT_URI;
  return `${env.APP_PUBLIC_URL.replace(/\/+$/, "")}/api/auth/oauth/google/callback`;
}

export function googleAuthorizeUrl(state: string) {
  const url = new URL(GOOGLE_AUTHORIZE_URL);
  url.searchParams.set("client_id", env.GOOGLE_CLIENT_ID ?? "");
  url.searchParams.set("redirect_uri", googleRedirectUri());
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", "openid email profile");
  url.searchParams.set("state", state);
  url.searchParams.set("access_type", "online");
  url.searchParams.set("prompt", "select_account");
  return url.toString();
}

export async function exchangeGoogleCode(code: string) {
  if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) {
    throw new Error("Google OAuth is not configured");
  }

  const response = await fetch(GOOGLE_TOKEN_URL, {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/x-www-form-urlencoded"
    },
    body: new URLSearchParams({
      client_id: env.GOOGLE_CLIENT_ID,
      client_secret: env.GOOGLE_CLIENT_SECRET,
      code,
      grant_type: "authorization_code",
      redirect_uri: googleRedirectUri()
    }),
    dispatcher: getProxyDispatcher(),
    signal: AbortSignal.timeout(15_000)
  } as RequestInit & { dispatcher?: ProxyAgent });

  const payload = await response.json().catch(() => null) as {
    access_token?: string;
    error?: string;
    error_description?: string;
  } | null;

  if (!response.ok || !payload?.access_token) {
    throw new Error(payload?.error_description || payload?.error || `Google token exchange failed: ${response.status}`);
  }

  return payload.access_token;
}

export async function fetchGoogleIdentity(accessToken: string) {
  const response = await fetch(GOOGLE_USERINFO_URL, {
    headers: {
      Accept: "application/json",
      Authorization: `Bearer ${accessToken}`
    },
    dispatcher: getProxyDispatcher(),
    signal: AbortSignal.timeout(15_000)
  } as RequestInit & { dispatcher?: ProxyAgent });

  if (!response.ok) {
    throw new Error(`Google userinfo failed: ${response.status}`);
  }

  const profile = await response.json() as {
    sub?: string;
    email?: string;
    email_verified?: boolean;
    name?: string;
    picture?: string;
  };

  if (!profile.sub || !profile.email) {
    throw new Error("Google profile is incomplete");
  }

  const email = profile.email.trim().toLowerCase();
  return {
    providerAccountId: profile.sub,
    login: email,
    name: profile.name?.trim() || email.split("@")[0],
    email,
    emailVerified: Boolean(profile.email_verified),
    avatarUrl: profile.picture ?? null
  };
}

function getProxyDispatcher() {
  const proxyUrl =
    process.env.HTTPS_PROXY ??
    process.env.HTTP_PROXY ??
    process.env.https_proxy ??
    process.env.http_proxy;

  if (!proxyUrl) return undefined;
  proxyDispatcher ??= new ProxyAgent(proxyUrl);
  return proxyDispatcher;
}
