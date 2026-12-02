import { flushMonitoring, initMonitoring } from "./lib/monitoring.js";
import { startEmailWorker, startEmbeddingWorker } from "./lib/jobs.js";
import { closeRedis } from "./lib/redis.js";

initMonitoring();

const workers = [startEmailWorker(), startEmbeddingWorker()];
process.stdout.write(`${JSON.stringify({ level: "info", service: "cai-worker", message: "workers started" })}\n`);

const shutdown = async () => {
  await Promise.all(workers.map((worker) => worker.close()));
  await closeRedis();
  await flushMonitoring();
  process.exit(0);
};

process.on("SIGINT", () => {
  void shutdown();
});

process.on("SIGTERM", () => {
  void shutdown();
});
