import type { EmailProvider, IdentityProvider } from "./external-services";

export function preproductionEmail(
  provider: EmailProvider,
  account?: string,
  inbox?: string,
): EmailProvider {
  return {
    async send(message) {
      if (!account || !inbox || message.to !== account)
        throw new Error("Recipient outside preproduction");
      return provider.send({ ...message, to: inbox });
    },
  };
}

// Only the dedicated test identity may reach the shared Firebase project.
export function preproductionIdentity(
  provider: IdentityProvider,
  db: CloudflareEnv["DB"],
  account?: string,
): IdentityProvider {
  const unavailable = async (): Promise<never> => {
    throw new Error("Identity outside preproduction");
  };
  return {
    activateWithPassword: (input) =>
      account && input.emailNormalized === account
        ? provider.activateWithPassword(input)
        : unavailable(),
    authenticateWithPassword: (input) =>
      account && input.emailNormalized === account
        ? provider.authenticateWithPassword(input)
        : unavailable(),
    async resetPassword(input) {
      if (
        !account ||
        !(await db
          .prepare(
            "SELECT 1 FROM account WHERE email_normalized=? AND firebase_uid=? AND status='active' AND role='alumni'",
          )
          .bind(account, input.uid)
          .first())
      )
        return unavailable();
      return provider.resetPassword(input);
    },
    verifyIdToken: unavailable,
    updateEmail: unavailable,
    deleteAccount: unavailable,
  };
}
