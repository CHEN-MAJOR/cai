import { ProxyAgent } from "undici";
import { env } from "../config/env.js";

const GITHUB_AUTHORIZE_URL = "https://github.com/login/oauth/authorize";
const GITHUB_TOKEN_URL = "https://github.com/login/oauth/access_token";
const GITHUB_API_URL = "https://api.github.com";

let proxyDispatcher: ProxyAgent | undefined;

export function githubOAuthConfigured() {
  return Boolean(env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET);
}

export function githubRedirectUri() {
  if (env.GITHUB_OAUTH_REDIRECT_URI) return env.GITHUB_OAUTH_REDIRECT_URI;
  return `${env.APP_PUBLIC_URL.replace(/\/+$/, "")}/api/auth/oauth/github/callback`;
}

export function githubAuthorizeUrl(state: string) {
  const url = new URL(GITHUB_AUTHORIZE_URL);
  url.searchParams.set("client_id", env.GITHUB_CLIENT_ID ?? "");
  url.searchParams.set("redirect_uri", githubRedirectUri());
  url.searchParams.set("scope", "read:user user:email");
  url.searchParams.set("state", state);
  url.searchParams.set("allow_signup", "true");
  return url.toString();
}

export async function exchangeGithubCode(code: string) {
  if (!env.GITHUB_CLIENT_ID || !env.GITHUB_CLIENT_SECRET) {
    throw new Error("GitHub OAuth is not configured");
  }

  const response = await fetch(GITHUB_TOKEN_URL, {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/x-www-form-urlencoded",
      "User-Agent": "cai"
    },
    body: new URLSearchParams({
      client_id: env.GITHUB_CLIENT_ID,
      client_secret: env.GITHUB_CLIENT_SECRET,
      code,
      redirect_uri: githubRedirectUri()
    }),
    dispatcher: getProxyDispatcher(),
    signal: AbortSignal.timeout(15_000)
  } as RequestInit & { dispatcher?: ProxyAgent });

  const payload = (await response.json().catch(() => null)) as {
    access_token?: string;
    error?: string;
    error_description?: string;
  } | null;

  if (!response.ok || !payload?.access_token) {
    throw new Error(payload?.error_description || payload?.error || `GitHub token exchange failed: ${response.status}`);
  }

  return payload.access_token;
}

export async function fetchGithubIdentity(accessToken: string) {
  const profile = await githubRequest<{
    id?: number;
    login?: string;
    name?: string | null;
    avatar_url?: string | null;
    email?: string | null;
  }>(`${GITHUB_API_URL}/user`, accessToken);

  if (!profile?.id || !profile.login) {
    throw new Error("GitHub profile is incomplete");
  }

  const emails = await githubRequest<
    Array<{
      email?: string;
      primary?: boolean;
      verified?: boolean;
    }>
  >(`${GITHUB_API_URL}/user/emails`, accessToken).catch(() => []);

  const verified =
    emails.find((item) => item.primary && item.verified && item.email) ??
    emails.find((item) => item.verified && item.email);
  const email = (verified?.email ?? profile.email ?? "").trim().toLowerCase() || null;

  return {
    providerAccountId: String(profile.id),
    login: profile.login,
    name: profile.name?.trim() || profile.login,
    email,
    emailVerified: Boolean(verified?.email || profile.email),
    avatarUrl: profile.avatar_url ?? null
  };
}

async function githubRequest<T>(url: string, accessToken: string): Promise<T> {
  const response = await fetch(url, {
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${accessToken}`,
      "User-Agent": "cai",
      "X-GitHub-Api-Version": "2022-11-28"
    },
    dispatcher: getProxyDispatcher(),
    signal: AbortSignal.timeout(15_000)
  } as RequestInit & { dispatcher?: ProxyAgent });

  if (!response.ok) {
    throw new Error(`GitHub API failed: ${response.status}`);
  }

  return response.json() as Promise<T>;
}

function getProxyDispatcher() {
  const proxyUrl =
    process.env.HTTPS_PROXY ?? process.env.HTTP_PROXY ?? process.env.https_proxy ?? process.env.http_proxy;

  if (!proxyUrl) return undefined;
  proxyDispatcher ??= new ProxyAgent(proxyUrl);
  return proxyDispatcher;
}
