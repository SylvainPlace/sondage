// @vitest-environment node
import { expect, it, vi } from "vitest";
import { createD1TestDatabase } from "@/test/d1";
import { preproductionIdentity } from "./preproduction";

it("requires activation and keeps each invited address separate from production", async () => {
  const { db, dispose } = await createD1TestDatabase();
  try {
    const emailNormalized = "bureau+test@example.org";
    await db
      .prepare("INSERT INTO account(id,email_normalized) VALUES ('member',?)")
      .bind(emailNormalized)
      .run();
    const signIn = vi.fn(async ({ emailNormalized }: { emailNormalized: string }) => ({
      emailNormalized,
      uid: "unique",
      authenticatedAt: new Date(),
    }));
    const resetPassword = vi.fn();
    const disabled = vi.fn();
    const identity = preproductionIdentity(
      {
        activateWithPassword: signIn,
        authenticateWithPassword: signIn,
        resetPassword,
        deleteAccount: disabled,
        updateEmail: disabled,
        verifyIdToken: disabled,
      },
      db,
      "secret",
      "test@example.org",
    );
    const input = { emailNormalized, password: "test-only" };
    await expect(identity.authenticateWithPassword(input)).rejects.toThrow();
    await expect(
      identity.activateWithPassword({ ...input, emailNormalized: "other@example.org" }),
    ).rejects.toThrow();
    expect(signIn).not.toHaveBeenCalled();
    const result = await identity.activateWithPassword(input);
    expect(result).toMatchObject({ emailNormalized, uid: "preprod:unique" });
    expect(signIn.mock.calls[0]?.[0].emailNormalized).toMatch(
      /^[a-f0-9]{64}@auth\.nil\.sylvain\.place$/,
    );
    await db
      .prepare("UPDATE account SET status='active',firebase_uid=? WHERE id='member'")
      .bind(result.uid)
      .run();
    await expect(identity.authenticateWithPassword(input)).resolves.toMatchObject({
      uid: result.uid,
      emailNormalized,
    });
    expect(signIn.mock.calls[1]).toEqual(signIn.mock.calls[0]);
    await expect(identity.resetPassword({ uid: "unique", password: "new" })).rejects.toThrow();
    await identity.resetPassword({ uid: result.uid, password: "new" });
    expect(resetPassword).toHaveBeenCalledExactlyOnceWith({ uid: "unique", password: "new" });
    await expect(identity.deleteAccount?.(result.uid)).rejects.toThrow();
    expect(disabled).not.toHaveBeenCalled();
  } finally {
    await dispose();
  }
});
