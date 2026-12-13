import type { WebCitation, WebSearchStatus } from "@cai/shared";
import dns from "node:dns/promises";
import { isIP } from "node:net";
import { ProxyAgent } from "undici";
import { env } from "../../config/env.js";

export interface WebSource extends WebCitation {
  content: string;
}

type Logger = { warn: (error: unknown) => void };

let proxyDispatcher: ProxyAgent | undefined;

export function getWebSearchStatus(): WebSearchStatus {
  const provider = env.WEB_SEARCH_PROVIDER;
  const enabled = provider !== "none" && Boolean(env.WEB_SEARCH_API_KEY);
  return {
    enabled,
    provider: enabled ? provider : "none",
    maxResults: env.WEB_SEARCH_MAX_RESULTS
  };
}

export async function gatherWebSources(query: string, logger?: Logger): Promise<WebSource[]> {
  const sources: WebSource[] = [];
  const urls = extractUrls(query).slice(0, env.WEB_FETCH_MAX_URLS);

  for (const url of urls) {
    try {
      sources.push(await fetchWebPage(url));
    } catch (error) {
      logger?.warn(error);
    }
  }

  const status = getWebSearchStatus();
  if (status.enabled) {
    try {
      const results = await searchWeb(query, status.maxResults);
      sources.push(...results);
    } catch (error) {
      logger?.warn(error);
    }
  }

  const seen = new Set<string>();
  return sources
    .filter((source) => {
      if (seen.has(source.url)) return false;
      seen.add(source.url);
      return true;
    })
    .map((source, index) => ({ ...source, index: index + 1 }));
}

export async function searchWeb(query: string, limit: number): Promise<WebSource[]> {
  const provider = env.WEB_SEARCH_PROVIDER;
  const apiKey = env.WEB_SEARCH_API_KEY;
  if (provider === "none" || !apiKey) return [];

  if (provider === "tavily") {
    const response = await webRequest("https://api.tavily.com/search", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        api_key: apiKey,
        query,
        max_results: limit,
        search_depth: "basic",
        include_answer: false,
        include_raw_content: false
      })
    });
    const payload = (await response.json()) as {
      results?: Array<{ title?: string; url?: string; content?: string }>;
    };
    return (payload.results ?? [])
      .filter((item) => item.url)
      .map((item) => toSource(item.title, item.url!, item.content));
  }

  if (provider === "serper") {
    const response = await webRequest("https://google.serper.dev/search", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-API-KEY": apiKey
      },
      body: JSON.stringify({ q: query, num: limit })
    });
    const payload = (await response.json()) as {
      organic?: Array<{ title?: string; link?: string; snippet?: string }>;
    };
    return (payload.organic ?? [])
      .filter((item) => item.link)
      .map((item) => toSource(item.title, item.link!, item.snippet));
  }

  const url = new URL("https://api.search.brave.com/res/v1/web/search");
  url.searchParams.set("q", query);
  url.searchParams.set("count", String(limit));
  const response = await webRequest(url.toString(), {
    headers: {
      Accept: "application/json",
      "X-Subscription-Token": apiKey
    }
  });
  const payload = (await response.json()) as {
    web?: {
      results?: Array<{ title?: string; url?: string; description?: string }>;
    };
  };
  return (payload.web?.results ?? [])
    .filter((item) => item.url)
    .map((item) => toSource(item.title, item.url!, item.description));
}

export async function fetchWebPage(url: string): Promise<WebSource> {
  const response = await fetchWithSafeRedirects(url);
  if (!response.ok || !response.body) {
    throw new Error(`Web page request failed: ${response.status}`);
  }

  const contentType = response.headers.get("content-type")?.toLowerCase() ?? "";
  if (
    contentType &&
    !contentType.includes("html") &&
    !contentType.includes("text/plain") &&
    !contentType.includes("xml")
  ) {
    await response.body.cancel();
    throw new Error(`Unsupported web page content type: ${contentType}`);
  }

  const html = await readBodyWithLimit(response, 1_000_000);
  const title = extractTitle(html) || new URL(response.url || url).hostname;
  const content = extractReadableText(html).slice(0, env.WEB_FETCH_MAX_CHARS);

  return {
    index: 0,
    title,
    url: response.url || url,
    snippet: content.slice(0, 500),
    content
  };
}

export function extractUrls(text: string) {
  const matches = text.match(/https?:\/\/[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]+/gi) ?? [];
  const seen = new Set<string>();
  const urls: string[] = [];

  for (const match of matches) {
    const cleaned = match.replace(/[.,;:!?，。；：！？）】]+$/g, "");
    try {
      const parsed = new URL(cleaned);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") continue;
      if (seen.has(parsed.toString())) continue;
      seen.add(parsed.toString());
      urls.push(parsed.toString());
    } catch {
      // Ignore malformed URLs.
    }
  }

  return urls;
}

export function extractReadableText(html: string) {
  const withoutNoise = html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, " ")
    .replace(/<svg\b[^>]*>[\s\S]*?<\/svg>/gi, " ");

  const withBreaks = withoutNoise
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|h[1-6]|tr|section|article|header|footer|blockquote)>/gi, "\n");

  return decodeHtmlEntities(withBreaks.replace(/<[^>]+>/g, " "))
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s*\n\s*\n+/g, "\n\n")
    .trim();
}

export function extractTitle(html: string) {
  const match = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  return match ? decodeHtmlEntities(match[1]).replace(/\s+/g, " ").trim() : "";
}

export async function assertPublicUrl(value: string) {
  const parsed = new URL(value);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Only http and https URLs are allowed");
  }

  const hostname = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (hostname === "localhost" || hostname.endsWith(".local") || hostname.endsWith(".internal")) {
    throw new Error("Private hostnames are not allowed");
  }

  if (isIP(hostname)) {
    if (isPrivateIp(hostname)) throw new Error("Private addresses are not allowed");
    return;
  }

  const addresses = await dns.lookup(hostname, { all: true });
  if (!addresses.length) throw new Error("Unable to resolve hostname");
  if (addresses.some((address) => isPrivateIp(address.address))) {
    throw new Error("Private addresses are not allowed");
  }
}

export function isPrivateIp(value: string) {
  const ip = value.toLowerCase();

  if (isIP(ip) === 4) {
    const parts = ip.split(".").map(Number);
    if (parts.length !== 4 || parts.some((part) => !Number.isFinite(part))) return true;
    const [first, second] = parts;
    return (
      first === 0 ||
      first === 10 ||
      first === 127 ||
      (first === 100 && second >= 64 && second <= 127) ||
      (first === 169 && second === 254) ||
      (first === 172 && second >= 16 && second <= 31) ||
      (first === 192 && second === 168) ||
      first >= 224
    );
  }

  if (isIP(ip) === 6) {
    if (ip === "::" || ip === "::1") return true;
    if (ip.startsWith("fc") || ip.startsWith("fd")) return true;
    if (ip.startsWith("fe8") || ip.startsWith("fe9") || ip.startsWith("fea") || ip.startsWith("feb")) return true;
    if (ip.startsWith("::ffff:")) return isPrivateIp(ip.slice(7));
    return false;
  }

  return true;
}

async function fetchWithSafeRedirects(url: string) {
  let current = url;

  for (let attempt = 0; attempt <= 3; attempt += 1) {
    await assertPublicUrl(current);
    const response = await webRequest(
      current,
      {
        redirect: "manual",
        headers: {
          Accept: "text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5",
          "User-Agent": "CAI-Bot/1.0"
        }
      },
      true
    );

    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get("location");
      await response.body?.cancel();
      if (!location) throw new Error("Redirect without location");
      current = new URL(location, current).toString();
      continue;
    }

    return response;
  }

  throw new Error("Too many redirects");
}

async function webRequest(url: string, init: RequestInit, allowRedirect = false) {
  const response = await fetch(url, {
    ...init,
    dispatcher: getProxyDispatcher(),
    signal: AbortSignal.timeout(env.WEB_SEARCH_TIMEOUT_MS)
  } as RequestInit & { dispatcher?: ProxyAgent });

  const isRedirect = allowRedirect && [301, 302, 303, 307, 308].includes(response.status);
  if (!response.ok && !isRedirect) {
    const body = await response.text();
    throw new Error(`Web request failed: ${response.status} ${truncate(body, 300)}`);
  }

  return response;
}

async function readBodyWithLimit(response: Response, maxBytes: number) {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const remaining = maxBytes - total;
      if (remaining <= 0) break;
      const chunk = value.byteLength > remaining ? value.slice(0, remaining) : value;
      chunks.push(chunk);
      total += chunk.byteLength;
    }
  } finally {
    reader.releaseLock();
  }

  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(merged);
}

function toSource(title: string | undefined, url: string, content: string | undefined): WebSource {
  const text = (content ?? "").replace(/\s+/g, " ").trim();
  return {
    index: 0,
    title: (title ?? "").trim() || new URL(url).hostname,
    url,
    snippet: text.slice(0, 500),
    content: text
  };
}

function decodeHtmlEntities(value: string) {
  return value
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, decimal) => String.fromCodePoint(Number(decimal)));
}

function getProxyDispatcher() {
  const proxyUrl =
    process.env.HTTPS_PROXY ?? process.env.HTTP_PROXY ?? process.env.https_proxy ?? process.env.http_proxy;

  if (!proxyUrl) return undefined;
  proxyDispatcher ??= new ProxyAgent(proxyUrl);
  return proxyDispatcher;
}

function truncate(value: string, maxLength: number) {
  return value.length > maxLength ? `${value.slice(0, maxLength)}...` : value;
}
