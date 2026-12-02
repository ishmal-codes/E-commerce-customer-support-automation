import { serverConfig } from "./config";

/**
 * Best-effort per-instance sliding-window rate limiter.
 * On Vercel serverless, limits apply per warm lambda instance rather than globally.
 */
const buckets = new Map<string, number[]>();

export function checkRateLimit(key: string): { allowed: boolean; retryAfterSec: number } {
  const now = Date.now();
  const windowMs = serverConfig.rateLimit.windowMs;
  const max = serverConfig.rateLimit.max;

  const timestamps = (buckets.get(key) ?? []).filter((t) => now - t < windowMs);
  if (timestamps.length >= max) {
    buckets.set(key, timestamps);
    const oldest = timestamps[0] ?? now;
    const retryAfterSec = Math.max(1, Math.ceil((windowMs - (now - oldest)) / 1000));
    return { allowed: false, retryAfterSec };
  }

  timestamps.push(now);
  buckets.set(key, timestamps);
  return { allowed: true, retryAfterSec: 0 };
}
