import { hashOpaqueToken } from "@/lib/security/opaque-token";
import type { IdentityProvider } from "./external-services";

const prefix = "preprod:";

// Keep beta passwords independent from accounts in the shared Firebase project.
export function preproductionIdentity(
  provider: IdentityProvider,
  db: CloudflareEnv["DB"],
  pepper: string,
  legacyAccount?: string,
): IdentityProvider {
  const unavailable = async (): Promise<never> => {
    throw new Error("Identity outside preproduction");
  };
  async function access(input: { emailNormalized: string; password: string }, activate: boolean) {
    const row = await db
      .prepare("SELECT id, firebase_uid FROM account WHERE email_normalized=? AND status=?")
      .bind(input.emailNormalized, activate ? "eligible" : "active")
      .first<{ id: string; firebase_uid: string | null }>();
    if (!row) return unavailable();
    const legacy =
      !activate && input.emailNormalized === legacyAccount && !row.firebase_uid?.startsWith(prefix);
    if (!activate && !legacy && !row.firebase_uid?.startsWith(prefix)) return unavailable();
    const alias = legacy
      ? input.emailNormalized
      : (await hashOpaqueToken("firebase:" + row.id, pepper)) + "@auth.nil.sylvain.place";
    const credentials = { ...input, emailNormalized: alias };
    const identity = activate
      ? await provider.activateWithPassword(credentials)
      : await provider.authenticateWithPassword(credentials);
    const uid = legacy ? identity.uid : prefix + identity.uid;
    if (identity.emailNormalized !== alias || (!activate && row.firebase_uid !== uid))
      return unavailable();
    return { ...identity, uid, emailNormalized: input.emailNormalized };
  }
  return {
    activateWithPassword: (input) => access(input, true),
    authenticateWithPassword: (input) => access(input, false),
    async resetPassword(input) {
      const row = await db
        .prepare("SELECT email_normalized FROM account WHERE firebase_uid=? AND status='active'")
        .bind(input.uid)
        .first<{ email_normalized: string }>();
      if (!row) return unavailable();
      if (input.uid.startsWith(prefix))
        return provider.resetPassword({ ...input, uid: input.uid.slice(prefix.length) });
      if (legacyAccount && row.email_normalized === legacyAccount)
        return provider.resetPassword(input);
      return unavailable();
    },
    verifyIdToken: unavailable,
    updateEmail: unavailable,
    deleteAccount: unavailable,
  };
}
