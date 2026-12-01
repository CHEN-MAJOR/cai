import type { KnowledgeCitation, WebCitation } from "@cai/shared";
import type { AiToolCall, AiToolDefinition } from "../ai/ai.service.js";
import { retrieveKnowledge } from "../knowledge/retrieval.js";
import { fetchWebPage, getWebSearchStatus, searchWeb } from "../web/web-search.js";

export interface ToolContext {
  knowledgeBaseId: string | null;
  webSearchEnabled: boolean;
  webFetchEnabled: boolean;
}

export interface ToolExecutionResult {
  content: string;
  citations?: KnowledgeCitation[];
  webCitations?: WebCitation[];
  error?: boolean;
}

export const TOOL_LABELS: Record<string, string> = {
  knowledge_search: "搜索知识库",
  web_search: "联网搜索",
  fetch_url: "读取网页",
  current_time: "获取当前时间"
};

export function buildToolDefinitions(context: ToolContext): AiToolDefinition[] {
  const tools: AiToolDefinition[] = [
    {
      type: "function",
      function: {
        name: "current_time",
        description: "获取服务器当前日期和时间。当用户询问今天日期、现在时间或相对时间时使用。",
        parameters: {
          type: "object",
          properties: {},
          additionalProperties: false
        }
      }
    }
  ];

  if (context.knowledgeBaseId) {
    tools.push({
      type: "function",
      function: {
        name: "knowledge_search",
        description: "搜索当前对话关联的知识库，查找与问题相关的资料。需要引用用户资料时使用。",
        parameters: {
          type: "object",
          properties: {
            query: { type: "string", description: "要在知识库中搜索的问题或关键词" },
            limit: { type: "integer", minimum: 1, maximum: 10, description: "返回片段数量，默认 5" }
          },
          required: ["query"],
          additionalProperties: false
        }
      }
    });
  }

  const webStatus = getWebSearchStatus();
  if (context.webSearchEnabled && webStatus.enabled) {
    tools.push({
      type: "function",
      function: {
        name: "web_search",
        description: "联网搜索最新网页资料。需要实时信息或用户明确要求联网时使用。",
        parameters: {
          type: "object",
          properties: {
            query: { type: "string", description: "搜索关键词" },
            limit: { type: "integer", minimum: 1, maximum: 10, description: "返回结果数量，默认 5" }
          },
          required: ["query"],
          additionalProperties: false
        }
      }
    });
  }

  if (context.webFetchEnabled) {
    tools.push({
      type: "function",
      function: {
        name: "fetch_url",
        description: "读取一个公开网页的正文。用户给出网址或需要查看某个网页时使用。",
        parameters: {
          type: "object",
          properties: {
            url: { type: "string", description: "要读取的完整 http 或 https 网址" }
          },
          required: ["url"],
          additionalProperties: false
        }
      }
    });
  }

  return tools;
}

export async function executeTool(
  call: AiToolCall,
  context: ToolContext
): Promise<ToolExecutionResult> {
  let args: Record<string, unknown>;
  try {
    args = call.function.arguments
      ? JSON.parse(call.function.arguments) as Record<string, unknown>
      : {};
  } catch {
    return { content: "工具参数不是有效的 JSON。", error: true };
  }

  try {
    switch (call.function.name) {
      case "knowledge_search":
        return await knowledgeSearch(args, context);
      case "web_search":
        return await webSearch(args, context);
      case "fetch_url":
        return await fetchUrl(args);
      case "current_time":
        return currentTime();
      default:
        return { content: `未知工具：${call.function.name}`, error: true };
    }
  } catch (error) {
    return {
      content: error instanceof Error ? error.message : "工具执行失败。",
      error: true
    };
  }
}

async function knowledgeSearch(
  args: Record<string, unknown>,
  context: ToolContext
): Promise<ToolExecutionResult> {
  if (!context.knowledgeBaseId) {
    return { content: "当前对话没有关联知识库。", error: true };
  }

  const query = String(args.query ?? "").trim();
  if (!query) return { content: "缺少搜索关键词。", error: true };
  const limit = clampLimit(args.limit);

  const citations = await retrieveKnowledge(context.knowledgeBaseId, query, limit);
  if (!citations.length) {
    return { content: "知识库中没有找到相关内容。", citations: [] };
  }

  return {
    content: [
      "知识库搜索结果：",
      ...citations.map(
        (citation) => `- 《${citation.documentName}》\n${citation.snippet}`
      )
    ].join("\n\n"),
    citations
  };
}

async function webSearch(
  args: Record<string, unknown>,
  context: ToolContext
): Promise<ToolExecutionResult> {
  if (!context.webSearchEnabled || !getWebSearchStatus().enabled) {
    return { content: "尚未配置联网搜索服务。", error: true };
  }

  const query = String(args.query ?? "").trim();
  if (!query) return { content: "缺少搜索关键词。", error: true };
  const limit = clampLimit(args.limit);
  const results = await searchWeb(query, limit);

  if (!results.length) {
    return { content: "没有找到相关搜索结果。", webCitations: [] };
  }

  return {
    content: [
      "联网搜索结果：",
      ...results.map(
        (result) => `- ${result.title}\n  ${result.url}\n  ${result.snippet}`
      )
    ].join("\n\n"),
    webCitations: results.map((result, index) => ({
      index: index + 1,
      title: result.title,
      url: result.url,
      snippet: result.snippet
    }))
  };
}

async function fetchUrl(
  args: Record<string, unknown>
): Promise<ToolExecutionResult> {
  const url = String(args.url ?? "").trim();
  if (!url) return { content: "缺少网址。", error: true };

  const page = await fetchWebPage(url);
  return {
    content: [
      `网页标题：${page.title}`,
      `网页地址：${page.url}`,
      page.content.slice(0, 6_000)
    ].join("\n\n"),
    webCitations: [
      {
        index: 1,
        title: page.title,
        url: page.url,
        snippet: page.snippet
      }
    ]
  };
}

function currentTime(): ToolExecutionResult {
  const now = new Date();
  return {
    content: [
      `本地时间：${now.toLocaleString("zh-CN")}`,
      `ISO 时间：${now.toISOString()}`
    ].join("\n")
  };
}

function clampLimit(value: unknown) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return 5;
  return Math.min(10, Math.max(1, Math.round(numeric)));
}
