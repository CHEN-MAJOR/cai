import { Queue, Worker } from "bullmq";
import type { FastifyBaseLogger } from "fastify";
import { getQueueRedis } from "./redis.js";
import { captureException } from "./monitoring.js";
import { sendPasswordResetEmail, sendVerificationEmail } from "./mailer.js";

export type EmailJob =
  | { kind: "verify"; email: string; name: string | null; token: string }
  | { kind: "reset"; email: string; name: string | null; token: string };

const QUEUE_NAME = "cai-email";
let emailQueue: Queue<EmailJob> | null = null;

function getEmailQueue() {
  const connection = getQueueRedis();
  if (!connection) return null;
  emailQueue ??= new Queue<EmailJob>(QUEUE_NAME, {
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

export function startEmailWorker() {
  const connection = getQueueRedis();
  if (!connection) throw new Error("REDIS_URL is required to start the email worker");

  const worker = new Worker<EmailJob>(
    QUEUE_NAME,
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

function writeLog(level: "info" | "error", message: string, fields: Record<string, unknown>) {
  process.stdout.write(`${JSON.stringify({ level, time: Date.now(), service: "cai-worker", message, ...fields })}\n`);
}
