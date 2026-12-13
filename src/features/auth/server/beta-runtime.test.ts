// @vitest-environment node
import { describe, expect, it, vi } from "vitest";

import { hashOpaqueToken } from "@/lib/security/opaque-token";
import { getAuthRuntime, getLoginRuntime } from "./runtime";

const env = vi.hoisted(() => ({
  BETA_MODE: "isolated",
  SESSION_TOKEN_PEPPER: "test-only",
  BETA_ACCOUNTS: "{}",
}));
vi.mock("@opennextjs/cloudflare", () => ({ getCloudflareContext: async () => ({ env }) }));

describe("isolated beta", () => {
  it("accepts only a matching test account and never falls back to external auth", async () => {
    const emailNormalized = "beta@example.org";
    const password = "test-only";
    const digest = await hashOpaqueToken(
      emailNormalized + ":" + password,
      env.SESSION_TOKEN_PEPPER,
    );
    env.BETA_ACCOUNTS = JSON.stringify({ [emailNormalized]: { uid: "beta-test", digest } });
    const { identity } = await getLoginRuntime();
    await expect(
      identity.authenticateWithPassword({ emailNormalized, password }),
    ).resolves.toMatchObject({ uid: "beta-test" });
    await expect(
      identity.authenticateWithPassword({ emailNormalized, password: "wrong" }),
    ).rejects.toThrow();
    await expect(
      identity.authenticateWithPassword({ emailNormalized: "other@example.org", password }),
    ).rejects.toThrow();
    await expect(getAuthRuntime()).rejects.toThrow("External accounts disabled");
  });
});
