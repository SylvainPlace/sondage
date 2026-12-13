// @vitest-environment node

import { describe, expect, it } from "vitest";

import { createD1TestDatabase } from "@/test/d1";

import { enforceAuthRateLimit } from "./auth-rate-limit";

describe("authentication rate limit", () => {
  it("rejects requests above the limit without storing the email or IP", async () => {
    const database = await createD1TestDatabase();
    const request = new Request("https://alumni.example/api/auth/login", {
      method: "POST",
      headers: {
        "cf-connecting-ip": "203.0.113.42",
        "content-type": "application/json",
      },
      body: JSON.stringify({ email: "Alice@Example.org", password: "secret" }),
    });
    const now = new Date("2026-09-22T10:00:00.000Z");

    expect(
      await enforceAuthRateLimit(request, {
        db: database.db,
        pepper: "rate-limit-pepper",
        action: "login",
        limit: 2,
        windowSeconds: 60,
        now,
      }),
    ).toBeNull();
    expect(
      await enforceAuthRateLimit(request, {
        db: database.db,
        pepper: "rate-limit-pepper",
        action: "login",
        limit: 2,
        windowSeconds: 60,
        now,
      }),
    ).toBeNull();

    const blocked = await enforceAuthRateLimit(request, {
      db: database.db,
      pepper: "rate-limit-pepper",
      action: "login",
      limit: 2,
      windowSeconds: 60,
      now,
    });
    expect(blocked?.status).toBe(429);
    expect(blocked?.headers.get("retry-after")).toBe("60");
    await expect(blocked?.json()).resolves.toEqual({
      error: { code: "rate_limited", message: "Trop de tentatives, veuillez réessayer plus tard" },
    });

    const stored = await database.db
      .prepare("SELECT limiter_key FROM auth_rate_limit")
      .first<{ limiter_key: string }>();
    expect(stored?.limiter_key).not.toContain("alice@example.org");
    expect(stored?.limiter_key).not.toContain("203.0.113.42");
    await database.dispose();
  });

  it("opens a fresh window after the configured duration", async () => {
    const database = await createD1TestDatabase();
    const request = new Request("https://alumni.example/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ email: "alice@example.org" }),
    });

    expect(
      await enforceAuthRateLimit(request, {
        db: database.db,
        pepper: "rate-limit-pepper",
        action: "login",
        limit: 1,
        windowSeconds: 60,
        now: new Date("2026-09-22T10:00:00.000Z"),
      }),
    ).toBeNull();
    expect(
      await enforceAuthRateLimit(request, {
        db: database.db,
        pepper: "rate-limit-pepper",
        action: "login",
        limit: 1,
        windowSeconds: 60,
        now: new Date("2026-09-22T10:01:00.000Z"),
      }),
    ).toBeNull();

    await database.dispose();
  });
});
