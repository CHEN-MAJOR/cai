import dotenv from "dotenv";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

// Compute __dirname in ES module
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Configuration precedence: real process environment > apps/api/.env > root .env.
// This keeps CI/container/test overrides authoritative over checked-in example values.
const localEnv = path.resolve(__dirname, "../../.env");
const rootEnv = path.resolve(__dirname, "../../../../.env");
const processEnvKeys = new Set(Object.keys(process.env));
const fileValues: Record<string, string> = {};

for (const file of [rootEnv, localEnv]) {
  if (fs.existsSync(file)) {
    Object.assign(fileValues, dotenv.parse(fs.readFileSync(file)));
  }
}

if (!Object.keys(fileValues).length) {
  const defaultEnv = path.resolve(process.cwd(), ".env");
  if (fs.existsSync(defaultEnv)) {
    Object.assign(fileValues, dotenv.parse(fs.readFileSync(defaultEnv)));
  }
}

for (const [key, value] of Object.entries(fileValues)) {
  if (!processEnvKeys.has(key)) process.env[key] = value;
}
import { z } from "zod";

const optionalString = z.preprocess(
  (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
  z.string().optional()
);
const optionalUrl = z.preprocess(
  (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
  z.string().url().optional()
);
const booleanValue = z.preprocess((value) => {
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    return value.trim().toLowerCase() === "true" || value.trim() === "1";
  }
  return value;
}, z.boolean());
const optionalBoolean = z.preprocess((value) => {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    return value.trim().toLowerCase() === "true" || value.trim() === "1";
  }
  return value;
}, z.boolean().optional());

const envSchema = z.object({
  NODE_ENV: z
    .enum(["development", "test", "production"])
    .default("development"),
  PORT: z.coerce.number().int().positive().default(4000),
  WEB_ORIGIN: z.string().default("http://localhost:5173"),
  APP_PUBLIC_URL: z.string().default("http://localhost:5173"),
  TRUST_PROXY: booleanValue.default(false),
  AUTH_COOKIE_SECURE: optionalBoolean,
  AUTH_SESSION_DAYS: z.coerce.number().int().min(1).max(365).default(30),
  AUTH_SESSION_SHORT_DAYS: z.coerce.number().int().min(1).max(30).default(1),
  AUTH_MAX_FAILED_ATTEMPTS: z.coerce.number().int().min(3).max(20).default(5),
  AUTH_LOCK_MINUTES: z.coerce.number().int().min(1).max(1440).default(15),
  AUTH_DEV_EXPOSE_TOKENS: booleanValue.default(false),
  SMTP_HOST: optionalString,
  SMTP_PORT: z.coerce.number().int().min(1).max(65_535).default(587),
  SMTP_SECURE: booleanValue.default(false),
  SMTP_USER: optionalString,
  SMTP_PASS: optionalString,
  MAIL_FROM: optionalString,
  REDIS_URL: optionalString,
  REDIS_REQUIRED: booleanValue.default(false),
  METRICS_TOKEN: optionalString,
  SENTRY_DSN: optionalUrl,
  SENTRY_TRACES_SAMPLE_RATE: z.coerce.number().min(0).max(1).default(0.1),
  APP_VERSION: optionalString,
  GITHUB_CLIENT_ID: optionalString,
  GITHUB_CLIENT_SECRET: optionalString,
  GITHUB_OAUTH_REDIRECT_URI: optionalUrl,
  GOOGLE_CLIENT_ID: optionalString,
  GOOGLE_CLIENT_SECRET: optionalString,
  GOOGLE_OAUTH_REDIRECT_URI: optionalUrl,
  DATABASE_URL: z.string().optional(),
  AI_PROVIDER: z
    .enum([
      "mock",
      "openai",
      "openai-compatible",
      "deepseek",
      "qwen",
      "kimi",
      "gemini",
      "claude",
      "grok",
      "zhipu",
      "minimax",
      "doubao",
      "hunyuan",
      "siliconflow",
      "openrouter",
      "custom"
    ])
    .default("mock"),
  AI_BASE_URL: optionalUrl,
  AI_API_KEY: optionalString,
  AI_MODEL: optionalString,
  AI_MODELS: optionalString,
  OPENAI_API_KEY: optionalString,
  OPENAI_BASE_URL: optionalUrl,
  OPENAI_MODELS: optionalString,
  DEEPSEEK_API_KEY: optionalString,
  DEEPSEEK_BASE_URL: optionalUrl,
  DEEPSEEK_MODELS: optionalString,
  QWEN_API_KEY: optionalString,
  QWEN_BASE_URL: optionalUrl,
  QWEN_MODELS: optionalString,
  KIMI_API_KEY: optionalString,
  KIMI_BASE_URL: optionalUrl,
  KIMI_MODELS: optionalString,
  GEMINI_API_KEY: optionalString,
  GEMINI_BASE_URL: optionalUrl,
  GEMINI_MODELS: optionalString,
  ANTHROPIC_API_KEY: optionalString,
  ANTHROPIC_BASE_URL: optionalUrl,
  ANTHROPIC_MODELS: optionalString,
  XAI_API_KEY: optionalString,
  XAI_BASE_URL: optionalUrl,
  XAI_MODELS: optionalString,
  ZHIPU_API_KEY: optionalString,
  ZHIPU_BASE_URL: optionalUrl,
  ZHIPU_MODELS: optionalString,
  MINIMAX_API_KEY: optionalString,
  MINIMAX_BASE_URL: optionalUrl,
  MINIMAX_MODELS: optionalString,
  DOUBAO_API_KEY: optionalString,
  DOUBAO_BASE_URL: optionalUrl,
  DOUBAO_MODELS: optionalString,
  HUNYUAN_API_KEY: optionalString,
  HUNYUAN_BASE_URL: optionalUrl,
  HUNYUAN_MODELS: optionalString,
  SILICONFLOW_API_KEY: optionalString,
  SILICONFLOW_BASE_URL: optionalUrl,
  SILICONFLOW_MODELS: optionalString,
  OPENROUTER_API_KEY: optionalString,
  OPENROUTER_BASE_URL: optionalUrl,
  OPENROUTER_MODELS: optionalString,
  AI_REQUEST_TIMEOUT_MS: z.coerce.number().int().min(10_000).max(300_000).default(90_000),
  AI_MAX_RETRIES: z.coerce.number().int().min(0).max(5).default(2),
  EMBEDDING_PROVIDER: z
    .enum(["none", "openai-compatible", "gemini"])
    .default("none"),
  EMBEDDING_BASE_URL: optionalUrl,
  EMBEDDING_API_KEY: optionalString,
  EMBEDDING_MODEL: optionalString,
  EMBEDDING_DIMENSIONS: z.coerce.number().int().min(0).max(4096).default(768),
  EMBEDDING_BATCH_SIZE: z.coerce.number().int().min(1).max(64).default(32),
  EMBEDDING_MAX_CHUNKS: z.coerce.number().int().min(0).max(10_000).default(600),
  EMBEDDING_TIMEOUT_MS: z.coerce.number().int().min(5_000).max(120_000).default(60_000),
  WEB_SEARCH_PROVIDER: z
    .enum(["none", "tavily", "serper", "brave"])
    .default("none"),
  WEB_SEARCH_API_KEY: optionalString,
  WEB_SEARCH_MAX_RESULTS: z.coerce.number().int().min(1).max(10).default(5),
  WEB_SEARCH_TIMEOUT_MS: z.coerce.number().int().min(5_000).max(60_000).default(20_000),
  WEB_FETCH_MAX_URLS: z.coerce.number().int().min(0).max(5).default(3),
  WEB_FETCH_MAX_CHARS: z.coerce.number().int().min(1_000).max(100_000).default(20_000),
  WEEKLY_TOKEN_QUOTA: z.coerce.number().int().min(0).max(1_000_000_000).default(0),
  USER_STORAGE_QUOTA_MB: z.coerce.number().int().min(0).max(1_000_000).default(0),
  STORAGE_DRIVER: z.enum(["local", "s3"]).default("local"),
  S3_ENDPOINT: optionalUrl,
  S3_REGION: z.string().default("us-east-1"),
  S3_BUCKET: optionalString,
  S3_ACCESS_KEY_ID: optionalString,
  S3_SECRET_ACCESS_KEY: optionalString,
  S3_FORCE_PATH_STYLE: booleanValue.default(true),
  SSE_HEARTBEAT_MS: z.coerce.number().int().min(5_000).max(60_000).default(15_000)
});

export const env = envSchema.parse(process.env);

export const allowedOrigins = env.WEB_ORIGIN.split(",").map((origin) =>
  origin.trim()
);
