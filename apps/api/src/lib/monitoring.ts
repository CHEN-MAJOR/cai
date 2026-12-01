import * as Sentry from "@sentry/node";
import { env } from "../config/env.js";

let enabled = false;

export function initMonitoring() {
  if (!env.SENTRY_DSN) return;
  Sentry.init({
    dsn: env.SENTRY_DSN,
    environment: env.NODE_ENV,
    release: env.APP_VERSION,
    tracesSampleRate: env.SENTRY_TRACES_SAMPLE_RATE
  });
  enabled = true;
}

export function captureException(
  error: unknown,
  context?: Record<string, string | number | boolean | undefined>
) {
  if (!enabled) return;
  Sentry.captureException(error, { extra: context });
}

export async function flushMonitoring() {
  if (!enabled) return;
  await Sentry.flush(2_000).catch(() => undefined);
}
