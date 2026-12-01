import { env } from "../../config/env.js";

export type AiProviderKey =
  | "mock"
  | "openai"
  | "deepseek"
  | "qwen"
  | "kimi"
  | "gemini"
  | "claude"
  | "grok"
  | "zhipu"
  | "minimax"
  | "doubao"
  | "hunyuan"
  | "siliconflow"
  | "openrouter"
  | "custom";

export interface AiModelOption {
  provider: string;
  providerLabel: string;
  model: string;
  label: string;
  isDefault: boolean;
}

export interface AiModelSelection {
  provider: string;
  model: string;
}

export interface AiModelConfig extends Omit<AiModelOption, "isDefault"> {
  baseUrl: string;
  apiKey: string;
  kind: "mock" | "openai-compatible";
}

export interface AiModelCatalog {
  models: AiModelOption[];
  defaultSelection: AiModelSelection;
}

interface ProviderPreset {
  key: Exclude<AiProviderKey, "mock" | "custom">;
  label: string;
  baseUrl: string;
  models: string[];
}

interface ProviderConfig {
  key: AiProviderKey;
  label: string;
  baseUrl: string;
  apiKey: string;
  models: string[];
}

interface ProviderEnv {
  apiKey?: string;
  baseUrl?: string;
  models?: string;
}

const PROVIDER_PRESETS: ProviderPreset[] = [
  {
    key: "openai",
    label: "OpenAI",
    baseUrl: "https://api.openai.com/v1",
    models: ["gpt-4o-mini", "gpt-4o"]
  },
  {
    key: "deepseek",
    label: "DeepSeek",
    baseUrl: "https://api.deepseek.com/v1",
    models: ["deepseek-chat", "deepseek-reasoner"]
  },
  {
    key: "qwen",
    label: "通义千问",
    baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    models: ["qwen-plus", "qwen-max", "qwen-turbo"]
  },
  {
    key: "kimi",
    label: "Kimi",
    baseUrl: "https://api.moonshot.cn/v1",
    models: ["kimi-latest", "moonshot-v1-32k", "moonshot-v1-128k"]
  },
  {
    key: "gemini",
    label: "Google Gemini",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    models: [
      "gemini-2.5-flash",
      "gemini-3.6-flash",
      "gemini-3.8-flash",
      "gemini-flash-latest",
      "gemini-pro-latest"
    ]
  },
  {
    key: "claude",
    label: "Anthropic Claude",
    baseUrl: "https://api.anthropic.com/v1",
    models: ["claude-sonnet-4-5", "claude-haiku-4-5", "claude-opus-4-1"]
  },
  {
    key: "grok",
    label: "xAI Grok",
    baseUrl: "https://api.x.ai/v1",
    models: ["grok-4", "grok-4-fast", "grok-3-mini"]
  },
  {
    key: "zhipu",
    label: "智谱 GLM",
    baseUrl: "https://open.bigmodel.cn/api/paas/v4",
    models: ["glm-4.6", "glm-4.5", "glm-4-flash"]
  },
  {
    key: "minimax",
    label: "MiniMax",
    baseUrl: "https://api.minimax.chat/v1",
    models: ["MiniMax-M2", "MiniMax-Text-01"]
  },
  {
    key: "doubao",
    label: "豆包 · 火山方舟",
    baseUrl: "https://ark.cn-beijing.volces.com/api/v3",
    models: ["doubao-seed-1-6-250615", "doubao-1-5-pro-32k-250115"]
  },
  {
    key: "hunyuan",
    label: "腾讯混元",
    baseUrl: "https://api.hunyuan.cloud.tencent.com/v1",
    models: ["hunyuan-t1-latest", "hunyuan-turbos-latest", "hunyuan-lite"]
  },
  {
    key: "siliconflow",
    label: "硅基流动",
    baseUrl: "https://api.siliconflow.cn/v1",
    models: ["deepseek-ai/DeepSeek-V3", "Qwen/Qwen2.5-72B-Instruct"]
  },
  {
    key: "openrouter",
    label: "OpenRouter",
    baseUrl: "https://openrouter.ai/api/v1",
    models: [
      "anthropic/claude-sonnet-4.5",
      "x-ai/grok-4",
      "deepseek/deepseek-chat"
    ]
  }
];

const MODEL_LABELS: Record<string, string> = {
  "gpt-4o-mini": "GPT-4o mini",
  "gpt-4o": "GPT-4o",
  "deepseek-chat": "DeepSeek Chat",
  "deepseek-reasoner": "DeepSeek Reasoner",
  "qwen-plus": "Qwen Plus",
  "qwen-max": "Qwen Max",
  "qwen-turbo": "Qwen Turbo",
  "kimi-latest": "Kimi Latest",
  "moonshot-v1-8k": "Moonshot 8K",
  "moonshot-v1-32k": "Moonshot 32K",
  "moonshot-v1-128k": "Moonshot 128K",
  "gemini-2.5-flash": "Gemini 2.5 Flash",
  "gemini-2.5-pro": "Gemini 2.5 Pro",
  "gemini-3.6-flash": "Gemini 3.6 Flash",
  "gemini-3.8-flash": "Gemini 3.8 Flash",
  "gemini-flash-latest": "Gemini Flash Latest",
  "gemini-pro-latest": "Gemini Pro Latest",
  "claude-sonnet-4-5": "Claude Sonnet 4.5",
  "claude-haiku-4-5": "Claude Haiku 4.5",
  "claude-opus-4-1": "Claude Opus 4.1",
  "grok-4": "Grok 4",
  "grok-4-fast": "Grok 4 Fast",
  "grok-3-mini": "Grok 3 Mini",
  "glm-4.6": "GLM-4.6",
  "glm-4.5": "GLM-4.5",
  "glm-4-flash": "GLM-4 Flash",
  "MiniMax-M2": "MiniMax M2",
  "MiniMax-Text-01": "MiniMax Text 01",
  "doubao-seed-1-6-250615": "豆包 Seed 1.6",
  "doubao-1-5-pro-32k-250115": "豆包 1.5 Pro 32K",
  "hunyuan-t1-latest": "混元 T1",
  "hunyuan-turbos-latest": "混元 Turbo S",
  "hunyuan-lite": "混元 Lite",
  "deepseek-ai/DeepSeek-V3": "DeepSeek V3（硅基流动）",
  "Qwen/Qwen2.5-72B-Instruct": "Qwen 2.5 72B（硅基流动）",
  "anthropic/claude-sonnet-4.5": "Claude Sonnet 4.5（OpenRouter）",
  "x-ai/grok-4": "Grok 4（OpenRouter）",
  "deepseek/deepseek-chat": "DeepSeek Chat（OpenRouter）",
  mock: "本地模拟"
};

export class AiSelectionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AiSelectionError";
  }
}

export function getAiModelCatalog(): AiModelCatalog {
  const defaultProvider = normalizeProvider(env.AI_PROVIDER);
  const providers = buildProviderConfigs(defaultProvider);
  const includeMock = defaultProvider === "mock" || providers.length === 0;
  let defaultSelection = resolveDefaultSelection(providers, defaultProvider);

  const options: Array<Omit<AiModelOption, "isDefault">> = [];
  if (includeMock) {
    options.push({
      provider: "mock",
      providerLabel: "本地模拟",
      model: "mock",
      label: MODEL_LABELS.mock
    });
  }
  for (const provider of providers) {
    for (const model of provider.models) {
      options.push({
        provider: provider.key,
        providerLabel: provider.label,
        model,
        label: MODEL_LABELS[model] ?? model
      });
    }
  }

  if (!options.some((option) => matchesSelection(option, defaultSelection))) {
    const fallback = options[0];
    defaultSelection = fallback
      ? { provider: fallback.provider, model: fallback.model }
      : { provider: "mock", model: "mock" };
    if (!fallback) {
      options.push({
        provider: "mock",
        providerLabel: "本地模拟",
        model: "mock",
        label: MODEL_LABELS.mock
      });
    }
  }

  return {
    models: options.map((option) => ({
      ...option,
      isDefault: matchesSelection(option, defaultSelection)
    })),
    defaultSelection
  };
}

export function resolveAiSelection(
  provider?: string | null,
  model?: string | null
): AiModelConfig {
  const catalog = getAiModelCatalog();
  const requestedProvider = provider?.trim();
  const requestedModel = model?.trim();
  let selectedProvider = requestedProvider || catalog.defaultSelection.provider;

  if (!requestedProvider && requestedModel) {
    selectedProvider =
      catalog.models.find((option) => option.model === requestedModel)?.provider ??
      selectedProvider;
  }

  const providerOptions = catalog.models.filter(
    (option) => option.provider === selectedProvider
  );
  if (!providerOptions.length) {
    throw new AiSelectionError(`未配置模型供应商：${selectedProvider}。`);
  }

  const selectedOption = requestedModel
    ? providerOptions.find((option) => option.model === requestedModel)
    : providerOptions.find((option) => option.isDefault) ?? providerOptions[0];

  if (!selectedOption) {
    throw new AiSelectionError(
      `供应商 ${selectedProvider} 不支持模型：${requestedModel}。`
    );
  }

  if (selectedOption.provider === "mock") {
    return {
      ...selectedOption,
      baseUrl: "",
      apiKey: "",
      kind: "mock"
    };
  }

  const providerConfig = buildProviderConfigs(normalizeProvider(env.AI_PROVIDER)).find(
    (item) => item.key === selectedOption.provider
  );
  if (!providerConfig) {
    throw new AiSelectionError(`供应商 ${selectedProvider} 的配置不可用。`);
  }

  return {
    ...selectedOption,
    baseUrl: providerConfig.baseUrl,
    apiKey: providerConfig.apiKey,
    kind: "openai-compatible"
  };
}

function buildProviderConfigs(defaultProvider: AiProviderKey): ProviderConfig[] {
  const providers: ProviderConfig[] = [];

  for (const preset of PROVIDER_PRESETS) {
    const values = getProviderEnv(preset.key);
    const isDefault = defaultProvider === preset.key;
    // 只有 gemini/openai 保留旧的全局 AI_* 配置兼容；其他供应商使用自己的
    // *_API_KEY / *_BASE_URL / *_MODELS，避免切到 DeepSeek 时误用 Gemini 的配置。
    const useLegacyGlobal = isDefault && (preset.key === "gemini" || preset.key === "openai");
    const apiKey = values.apiKey ?? (useLegacyGlobal ? env.AI_API_KEY : undefined);
    if (!apiKey) continue;

    const baseUrl =
      values.baseUrl ??
      (useLegacyGlobal ? env.AI_BASE_URL : undefined) ??
      preset.baseUrl;
    let models = parseModelList(values.models);
    const useGlobalModel =
      isDefault &&
      Boolean(env.AI_MODEL) &&
      (useLegacyGlobal || modelLooksCompatible(preset.key, env.AI_MODEL!));

    if (!models?.length && useGlobalModel && env.AI_MODEL) {
      models = uniqueModels([env.AI_MODEL, ...preset.models]);
    }
    models ??= preset.models;

    providers.push({
      key: preset.key,
      label: preset.label,
      baseUrl: trimTrailingSlash(baseUrl),
      apiKey,
      models
    });
  }

  if (defaultProvider === "custom" && env.AI_API_KEY) {
    const models =
      parseModelList(env.AI_MODELS) ??
      (env.AI_MODEL ? [env.AI_MODEL] : ["gpt-4o-mini"]);
    providers.push({
      key: "custom",
      label: "自定义兼容",
      baseUrl: trimTrailingSlash(env.AI_BASE_URL ?? "https://api.openai.com/v1"),
      apiKey: env.AI_API_KEY,
      models
    });
  }

  return providers;
}

function resolveDefaultSelection(
  providers: ProviderConfig[],
  defaultProvider: AiProviderKey
): AiModelSelection {
  if (defaultProvider === "mock") {
    return { provider: "mock", model: "mock" };
  }

  const provider =
    providers.find((item) => item.key === defaultProvider) ?? providers[0];
  if (!provider) {
    return { provider: "mock", model: "mock" };
  }

  const model =
    provider.key === defaultProvider &&
    env.AI_MODEL &&
    provider.models.includes(env.AI_MODEL)
      ? env.AI_MODEL
      : provider.models[0];

  return { provider: provider.key, model };
}

function getProviderEnv(key: ProviderPreset["key"]): ProviderEnv {
  switch (key) {
    case "openai":
      return {
        apiKey: env.OPENAI_API_KEY,
        baseUrl: env.OPENAI_BASE_URL,
        models: env.OPENAI_MODELS
      };
    case "deepseek":
      return {
        apiKey: env.DEEPSEEK_API_KEY,
        baseUrl: env.DEEPSEEK_BASE_URL,
        models: env.DEEPSEEK_MODELS
      };
    case "qwen":
      return {
        apiKey: env.QWEN_API_KEY,
        baseUrl: env.QWEN_BASE_URL,
        models: env.QWEN_MODELS
      };
    case "kimi":
      return {
        apiKey: env.KIMI_API_KEY,
        baseUrl: env.KIMI_BASE_URL,
        models: env.KIMI_MODELS
      };
    case "gemini":
      return {
        apiKey: env.GEMINI_API_KEY,
        baseUrl: env.GEMINI_BASE_URL,
        models: env.GEMINI_MODELS
      };
    case "claude":
      return {
        apiKey: env.ANTHROPIC_API_KEY,
        baseUrl: env.ANTHROPIC_BASE_URL,
        models: env.ANTHROPIC_MODELS
      };
    case "grok":
      return {
        apiKey: env.XAI_API_KEY,
        baseUrl: env.XAI_BASE_URL,
        models: env.XAI_MODELS
      };
    case "zhipu":
      return {
        apiKey: env.ZHIPU_API_KEY,
        baseUrl: env.ZHIPU_BASE_URL,
        models: env.ZHIPU_MODELS
      };
    case "minimax":
      return {
        apiKey: env.MINIMAX_API_KEY,
        baseUrl: env.MINIMAX_BASE_URL,
        models: env.MINIMAX_MODELS
      };
    case "doubao":
      return {
        apiKey: env.DOUBAO_API_KEY,
        baseUrl: env.DOUBAO_BASE_URL,
        models: env.DOUBAO_MODELS
      };
    case "hunyuan":
      return {
        apiKey: env.HUNYUAN_API_KEY,
        baseUrl: env.HUNYUAN_BASE_URL,
        models: env.HUNYUAN_MODELS
      };
    case "siliconflow":
      return {
        apiKey: env.SILICONFLOW_API_KEY,
        baseUrl: env.SILICONFLOW_BASE_URL,
        models: env.SILICONFLOW_MODELS
      };
    case "openrouter":
      return {
        apiKey: env.OPENROUTER_API_KEY,
        baseUrl: env.OPENROUTER_BASE_URL,
        models: env.OPENROUTER_MODELS
      };
  }
}

const MODEL_PREFIXES: Partial<Record<AiProviderKey, string[]>> = {
  openai: ["gpt-", "o1", "o3", "o4"],
  deepseek: ["deepseek-"],
  qwen: ["qwen"],
  kimi: ["kimi-", "moonshot-"],
  gemini: ["gemini-"],
  claude: ["claude-"],
  grok: ["grok-"],
  zhipu: ["glm-"],
  minimax: ["minimax-", "abab"],
  doubao: ["doubao-", "ep-"],
  hunyuan: ["hunyuan-"],
  siliconflow: ["/"],
  openrouter: ["/"]
};

function modelLooksCompatible(provider: AiProviderKey, model: string) {
  const prefixes = MODEL_PREFIXES[provider];
  if (!prefixes) return false;
  const normalized = model.toLowerCase();
  return prefixes.some((prefix) => normalized.includes(prefix));
}

function normalizeProvider(value: string): AiProviderKey {
  if (value === "openai-compatible") return "custom";
  if (
    value === "openai" ||
    value === "deepseek" ||
    value === "qwen" ||
    value === "kimi" ||
    value === "gemini" ||
    value === "claude" ||
    value === "grok" ||
    value === "zhipu" ||
    value === "minimax" ||
    value === "doubao" ||
    value === "hunyuan" ||
    value === "siliconflow" ||
    value === "openrouter" ||
    value === "custom"
  ) {
    return value;
  }
  return "mock";
}

function parseModelList(value?: string) {
  if (!value) return undefined;
  const models = uniqueModels(
    value.split(",").map((item) => item.trim()).filter(Boolean)
  );
  return models.length ? models : undefined;
}

function uniqueModels(models: string[]) {
  return [...new Set(models)];
}

function matchesSelection(
  option: Pick<AiModelOption, "provider" | "model">,
  selection: AiModelSelection
) {
  return option.provider === selection.provider && option.model === selection.model;
}

function trimTrailingSlash(value: string) {
  return value.replace(/\/+$/, "");
}
