export interface RateLimitState {
  bucket: string;
  limit: number;
  remaining: number;
  resetAt?: Date;
}

export function parseRateLimit(headers: Headers, body: unknown): RateLimitState | null {
  const systemInfo = isRecord(body) ? body.system_info : undefined;
  const rateLimit = isRecord(systemInfo) && isRecord(systemInfo.rate_limit)
    ? systemInfo.rate_limit
    : {};

  const limit = Number(headers.get("x-ratelimit-limit") ?? rateLimit.limit ?? 0);
  const remaining = Number(headers.get("x-ratelimit-remaining") ?? rateLimit.remaining ?? 0);
  const reset = Number(headers.get("x-ratelimit-reset") ?? rateLimit.reset ?? 0);
  const bucket = String(headers.get("x-ratelimit-bucket") ?? rateLimit.bucket ?? "default");

  if (!limit && !remaining && !reset) return null;

  return {
    bucket,
    limit,
    remaining,
    ...(reset > 0 ? { resetAt: new Date(reset * 1000) } : {}),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
