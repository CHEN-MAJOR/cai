import { flushMonitoring, initMonitoring } from "./lib/monitoring.js";
import { startEmailWorker } from "./lib/jobs.js";
import { closeRedis } from "./lib/redis.js";

initMonitoring();

const worker = startEmailWorker();
process.stdout.write(`${JSON.stringify({ level: "info", service: "cai-worker", message: "worker started" })}\n`);

const shutdown = async () => {
  await worker.close();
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
