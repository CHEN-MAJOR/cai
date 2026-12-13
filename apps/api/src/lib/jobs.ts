import { Queue, Worker } from "bullmq";
import type { FastifyBaseLogger } from "fastify";
import { Redis } from "ioredis";
import { env } from "../config/env.js";
import { getQueueRedis } from "./redis.js";
import { captureException } from "./monitoring.js";
import { prisma } from "./prisma.js";
import { sendPasswordResetEmail, sendVerificationEmail } from "./mailer.js";
import { indexDocument } from "../modules/knowledge/indexing.js";

export type EmailJob =
  | { kind: "verify"; email: string; name: string | null; token: string }
  | { kind: "reset"; email: string; name: string | null; token: string };

export type EmbeddingJob = { documentId: string };

const EMAIL_QUEUE = "cai-email";
const EMBEDDING_QUEUE = "cai-embedding";
let emailQueue: Queue<EmailJob> | null = null;
let embeddingQueue: Queue<EmbeddingJob> | null = null;

function getEmailQueue() {
  const connection = getQueueRedis();
  if (!connection) return null;
  emailQueue ??= new Queue<EmailJob>(EMAIL_QUEUE, {
    connection,
    prefix: "cai",
    defaultJobOptions: {
      attempts: 3,
      backoff: { type: "exponential", delay: 5_000 },
      removeOnComplete: 1_000,
      removeOnFail: 5_000
    }
  });
  return emailQueue;
}

function getEmbeddingQueue() {
  const connection = getQueueRedis();
  if (!connection) return null;
  embeddingQueue ??= new Queue<EmbeddingJob>(EMBEDDING_QUEUE, {
    connection,
    prefix: "cai",
    defaultJobOptions: {
      attempts: 3,
      backoff: { type: "exponential", delay: 10_000 },
      removeOnComplete: 500,
      removeOnFail: 1_000
    }
  });
  return embeddingQueue;
}

async function deliverEmail(job: EmailJob) {
  if (job.kind === "verify") {
    return sendVerificationEmail({ email: job.email, name: job.name }, job.token);
  }
  return sendPasswordResetEmail({ email: job.email, name: job.name }, job.token);
}

export async function enqueueEmail(job: EmailJob, logger?: FastifyBaseLogger) {
  const queue = getEmailQueue();
  if (!queue) {
    await deliverEmail(job);
    return "inline" as const;
  }

  try {
    await queue.add(job.kind, job);
    return "queued" as const;
  } catch (error) {
    logger?.warn({ err: error, job: job.kind }, "email queue unavailable, sending inline");
    await deliverEmail(job).catch((inlineError) => {
      logger?.warn({ err: inlineError, job: job.kind }, "inline email delivery failed");
    });
    return "inline" as const;
  }
}

export async function enqueueDocumentIndexing(documentId: string, logger?: FastifyBaseLogger) {
  const queue = getEmbeddingQueue();
  if (!queue) {
    void indexDocument(documentId).catch((error) => {
      logger?.warn({ err: error, documentId }, "inline document indexing failed");
    });
    return "inline" as const;
  }

  try {
    await queue.add("document", { documentId });
    return "queued" as const;
  } catch (error) {
    logger?.warn({ err: error, documentId }, "embedding queue unavailable, indexing inline");
    void indexDocument(documentId).catch((inlineError) => {
      logger?.warn({ err: inlineError, documentId }, "inline document indexing failed");
    });
    return "inline" as const;
  }
}

export function startEmailWorker() {
  const connection = workerConnection();
  const worker = new Worker<EmailJob>(
    EMAIL_QUEUE,
    async (job) => {
      await deliverEmail(job.data);
    },
    { connection, prefix: "cai", concurrency: 5 }
  );

  worker.on("completed", (job) => {
    writeLog("info", "email job completed", { jobId: job.id, kind: job.name });
  });
  worker.on("failed", (job, error) => {
    captureException(error, { jobId: job?.id, kind: job?.name });
    writeLog("error", "email job failed", {
      jobId: job?.id,
      kind: job?.name,
      error: error.message
    });
  });
  worker.on("error", (error) => {
    writeLog("error", "email worker error", { error: error.message });
  });

  return worker;
}

export function startEmbeddingWorker() {
  const connection = workerConnection();
  const worker = new Worker<EmbeddingJob>(
    EMBEDDING_QUEUE,
    async (job) => {
      await indexDocument(job.data.documentId);
    },
    { connection, prefix: "cai", concurrency: 2 }
  );

  worker.on("completed", (job) => {
    writeLog("info", "embedding job completed", {
      jobId: job.id,
      documentId: job.data.documentId
    });
  });
  worker.on("failed", (job, error) => {
    captureException(error, {
      jobId: job?.id,
      kind: "embedding",
      documentId: job?.data.documentId
    });
    writeLog("error", "embedding job failed", {
      jobId: job?.id,
      documentId: job?.data.documentId,
      attemptsMade: job?.attemptsMade,
      error: error.message
    });
    if (job && job.attemptsMade >= (job.opts.attempts ?? 1)) {
      void prisma.knowledgeDocument
        .updateMany({
          where: { id: job.data.documentId },
          data: { status: "FAILED" }
        })
        .catch(() => undefined);
    }
  });
  worker.on("error", (error) => {
    writeLog("error", "embedding worker error", { error: error.message });
  });

  return worker;
}

function workerConnection() {
  if (!env.REDIS_URL) throw new Error("REDIS_URL is required to start workers");
  return new Redis(env.REDIS_URL, {
    maxRetriesPerRequest: null,
    enableReadyCheck: true,
    connectionName: "cai-worker"
  });
}

function writeLog(level: "info" | "error", message: string, fields: Record<string, unknown>) {
  process.stdout.write(`${JSON.stringify({ level, time: Date.now(), service: "cai-worker", message, ...fields })}\n`);
}
