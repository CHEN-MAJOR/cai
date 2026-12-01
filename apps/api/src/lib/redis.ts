import { Redis } from "ioredis";
import { env } from "../config/env.js";

let queueClient: Redis | null = null;
let rateLimitClient: Redis | null = null;

export function redisConfigured() {
  return Boolean(env.REDIS_URL);
}

export function getQueueRedis() {
  if (!env.REDIS_URL) return null;
  queueClient ??= new Redis(env.REDIS_URL, {
    maxRetriesPerRequest: null,
    enableReadyCheck: true,
    connectionName: "cai-queue"
  });
  return queueClient;
}

export function getRateLimitRedis() {
  if (!env.REDIS_URL) return null;
  rateLimitClient ??= new Redis(env.REDIS_URL, {
    connectTimeout: 500,
    maxRetriesPerRequest: 1,
    enableOfflineQueue: false,
    connectionName: "cai-rate-limit"
  });
  return rateLimitClient;
}

export async function checkRedis() {
  const client = getRateLimitRedis();
  if (!client) return null;
  try {
    return (await client.ping()) === "PONG";
  } catch {
    return false;
  }
}

export async function closeRedis() {
  const clients = [queueClient, rateLimitClient].filter((client): client is Redis => Boolean(client));
  queueClient = null;
  rateLimitClient = null;
  await Promise.all(
    clients.map(async (client) => {
      try {
        await client.quit();
      } catch {
        client.disconnect();
      }
    })
  );
}
