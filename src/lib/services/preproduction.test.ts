import { expect, it, vi } from "vitest";

import { preproductionEmail, preproductionIdentity } from "./preproduction";
import type { IdentityProvider } from "./external-services";

it("only sends the test alias's messages to the designated inbox", async () => {
  const send = vi.fn().mockResolvedValue({ messageId: "test" });
  const provider = preproductionEmail({ send }, "test@example.org", "inbox@example.org");
  const message = {
    to: "test@example.org",
    template: "activation-code",
    variables: {},
    idempotencyKey: "test",
  };
  await provider.send(message);
  expect(send).toHaveBeenCalledWith({ ...message, to: "inbox@example.org" });
  await expect(provider.send({ ...message, to: "other@example.org" })).rejects.toThrow();
  await expect(preproductionEmail({ send }).send(message)).rejects.toThrow();
  expect(send).toHaveBeenCalledTimes(1);
});

it("never changes a bureau identity through the Firebase test adapter", async () => {
  const external = vi.fn();
  const firebase: IdentityProvider = {
    activateWithPassword: external,
    authenticateWithPassword: external,
    verifyIdToken: external,
    resetPassword: external,
    updateEmail: external,
    deleteAccount: external,
  };
  const first = vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce({ found: 1 });
  const db = { prepare: () => ({ bind: () => ({ first }) }) } as unknown as CloudflareEnv["DB"];
  const identity = preproductionIdentity(firebase, db, "test@example.org");
  const input = { emailNormalized: "bureau@example.org", password: "unused" };
  await expect(identity.activateWithPassword(input)).rejects.toThrow();
  await expect(identity.authenticateWithPassword(input)).rejects.toThrow();
  await expect(identity.resetPassword({ uid: "bureau", password: "unused" })).rejects.toThrow();
  await expect(identity.deleteAccount?.("bureau")).rejects.toThrow();
  expect(external).not.toHaveBeenCalled();
  await identity.resetPassword({ uid: "test", password: "unused" });
  expect(external).toHaveBeenCalledOnce();
});
