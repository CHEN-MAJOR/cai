import type { ToolCallTrace } from "@cai/shared";
import type {
  AiChatMessage,
  AiStreamOptions,
  AiToolCall,
  AiToolDefinition,
  AiUsage
} from "../ai/ai.service.js";
import { streamAiResponse } from "../ai/ai.service.js";
import type { AiModelConfig } from "../ai/providers.js";
import { TOOL_LABELS, type ToolExecutionResult } from "./tools.js";

export type ToolStreamEvent =
  | { type: "content"; delta: string }
  | { type: "reasoning"; delta: string }
  | { type: "usage"; usage: AiUsage }
  | { type: "tool_status"; name: string; label: string; status: "start" | "done" | "error" }
  | { type: "tool_result"; trace: ToolCallTrace; result: ToolExecutionResult };

const MAX_ROUNDS = 3;
const MAX_CALLS_PER_ROUND = 5;

export async function* streamChatWithTools(
  messages: AiChatMessage[],
  modelConfig: AiModelConfig,
  options: AiStreamOptions,
  tools: AiToolDefinition[],
  executeTool: (call: AiToolCall) => Promise<ToolExecutionResult>,
  signal?: AbortSignal
): AsyncGenerator<ToolStreamEvent> {
  const conversation: AiChatMessage[] = [...messages];

  for (let round = 0; round < MAX_ROUNDS; round += 1) {
    let content = "";
    let toolCalls: AiToolCall[] = [];

    try {
      for await (const chunk of streamAiResponse(
        conversation,
        modelConfig,
        { ...options, tools },
        signal
      )) {
        if (chunk.type === "content") {
          content += chunk.delta;
          yield { type: "content", delta: chunk.delta };
        } else if (chunk.type === "reasoning") {
          yield { type: "reasoning", delta: chunk.delta };
        } else if (chunk.type === "usage") {
          yield { type: "usage", usage: chunk.usage };
        } else if (chunk.type === "tool_calls") {
          toolCalls = chunk.calls;
        }
      }
    } catch (error) {
      if (round === 0 && isToolUnsupportedError(error)) {
        yield* streamWithoutTools(conversation, modelConfig, options, signal);
        return;
      }
      throw error;
    }

    if (!toolCalls.length) return;

    conversation.push({
      role: "assistant",
      content: content || null,
      tool_calls: toolCalls
    });

    for (const call of toolCalls.slice(0, MAX_CALLS_PER_ROUND)) {
      const startedAt = Date.now();
      const label = TOOL_LABELS[call.function.name] ?? call.function.name;
      yield { type: "tool_status", name: call.function.name, label, status: "start" };

      const result = await executeTool(call);
      const trace: ToolCallTrace = {
        id: call.id,
        name: call.function.name,
        arguments: call.function.arguments,
        result: result.content.slice(0, 4_000),
        status: result.error ? "error" : "success",
        durationMs: Date.now() - startedAt
      };

      yield { type: "tool_result", trace, result };
      yield {
        type: "tool_status",
        name: call.function.name,
        label,
        status: result.error ? "error" : "done"
      };
      conversation.push({
        role: "tool",
        tool_call_id: call.id,
        content: result.content
      });
    }

    if (round === MAX_ROUNDS - 1) {
      yield* streamWithoutTools(conversation, modelConfig, options, signal);
      return;
    }
  }
}

async function* streamWithoutTools(
  messages: AiChatMessage[],
  modelConfig: AiModelConfig,
  options: AiStreamOptions,
  signal?: AbortSignal
): AsyncGenerator<ToolStreamEvent> {
  for await (const chunk of streamAiResponse(
    messages,
    modelConfig,
    {
      temperature: options.temperature,
      maxTokens: options.maxTokens,
      sessionId: options.sessionId
    },
    signal
  )) {
    if (chunk.type === "content") {
      yield { type: "content", delta: chunk.delta };
    } else if (chunk.type === "reasoning") {
      yield { type: "reasoning", delta: chunk.delta };
    } else if (chunk.type === "usage") {
      yield { type: "usage", usage: chunk.usage };
    }
  }
}

function isToolUnsupportedError(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  return /tool|function|not support|unsupported|invalid/i.test(message);
}
