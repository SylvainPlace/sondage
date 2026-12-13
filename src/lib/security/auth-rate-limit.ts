import type { D1Database } from "@cloudflare/workers-types";

import { normalizeEmail } from "@/features/accounts/server/account";
import { hashOpaqueToken } from "@/lib/security/opaque-token";

interface AuthRateLimitOptions {
  db: D1Database;
  pepper: string;
  action: string;
  limit: number;
  windowSeconds: number;
  now?: Date;
}

interface RateLimitRow {
  request_count: number;
}

export async function enforceAuthRateLimit(
  request: Request,
  options: AuthRateLimitOptions,
): Promise<Response | null> {
  const now = options.now ?? new Date();
  const windowMilliseconds = options.windowSeconds * 1_000;
  const windowStartedAt = new Date(
    Math.floor(now.getTime() / windowMilliseconds) * windowMilliseconds,
  );
  const identity = await requestIdentity(request);
  const limiterKey = await hashOpaqueToken(`${options.action}:${identity}`, options.pepper);

  const row = await options.db
    .prepare(
      `INSERT INTO auth_rate_limit (limiter_key, window_started_at, request_count)
       VALUES (?, ?, 1)
       ON CONFLICT (limiter_key, window_started_at)
       DO UPDATE SET request_count = request_count + 1
       RETURNING request_count`,
    )
    .bind(limiterKey, windowStartedAt.toISOString())
    .first<RateLimitRow>();

  if ((row?.request_count ?? 1) <= options.limit) return null;

  const retryAfter = Math.max(
    1,
    Math.ceil((windowStartedAt.getTime() + windowMilliseconds - now.getTime()) / 1_000),
  );
  return Response.json(
    {
      error: {
        code: "rate_limited",
        message: "Trop de tentatives, veuillez réessayer plus tard",
      },
    },
    { status: 429, headers: { "Retry-After": String(retryAfter), "Cache-Control": "no-store" } },
  );
}

async function requestIdentity(request: Request): Promise<string> {
  let email = "unknown";
  try {
    const body: unknown = await request.clone().json();
    if (isRecord(body) && typeof body.email === "string") email = normalizeEmail(body.email);
  } catch {
    // Invalid bodies are still limited by their network identity.
  }
  const remoteAddress = request.headers.get("cf-connecting-ip") ?? "unknown";
  return `${remoteAddress}:${email}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
