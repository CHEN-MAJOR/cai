import { buildApp } from "./app.js";
import { env } from "./config/env.js";
import { prisma } from "./lib/prisma.js";
import { flushMonitoring, initMonitoring } from "./lib/monitoring.js";

initMonitoring();

const app = await buildApp();

try {
  await app.listen({
    port: env.PORT,
    host: "0.0.0.0"
  });
  app.log.info({ version: env.APP_VERSION }, "CAI API started");
} catch (error) {
  app.log.error(error);
  await prisma.$disconnect();
  process.exit(1);
}

const shutdown = async () => {
  app.log.info("Shutting down CAI API");
  await app.close();
  await prisma.$disconnect();
  await flushMonitoring();
};

process.on("SIGINT", () => {
  void shutdown().then(() => process.exit(0));
});

process.on("SIGTERM", () => {
  void shutdown().then(() => process.exit(0));
});
