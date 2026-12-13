import { getCloudflareContext } from "@opennextjs/cloudflare";

import { normalizeEmail } from "@/features/accounts/server/account";
import { hashOpaqueToken } from "@/lib/security/opaque-token";
import { preproductionEmail, preproductionIdentity } from "@/lib/services/preproduction";
import {
  FirebaseIdentityProvider,
  ResendEmailProvider,
  TurnstileProvider,
} from "@/lib/services/cloud-providers";

// Preserve the bureau's existing credentials alongside the Firebase test account.
export async function getLoginRuntime() {
  const { env } = await getCloudflareContext({ async: true });
  if (!env.BETA_MODE) return getAuthRuntime();
  const sessionPepper = runtimeSecret(env.SESSION_TOKEN_PEPPER, "SESSION_TOKEN_PEPPER");
  const accounts: Record<string, { uid: string; digest: string }> = JSON.parse(
    env.BETA_ACCOUNTS ?? "{}",
  );
  return {
    db: env.DB,
    sessionPepper,
    identity: {
      async authenticateWithPassword(input: { emailNormalized: string; password: string }) {
        const emailNormalized = normalizeEmail(input.emailNormalized);
        if (env.BETA_MODE === "preproduction" && emailNormalized === env.PREPROD_ACCOUNT) {
          return (await getAuthRuntime()).identity.authenticateWithPassword(input);
        }
        const account = accounts[emailNormalized];
        const digest = await hashOpaqueToken(emailNormalized + ":" + input.password, sessionPepper);
        if (!account?.uid || digest !== account.digest) throw new Error("Invalid beta credentials");
        return { uid: account.uid, emailNormalized, authenticatedAt: new Date() };
      },
    },
  };
}

export async function getAuthRuntime() {
  const { env } = await getCloudflareContext({ async: true });
  if (env.BETA_MODE === "isolated") throw new Error("External accounts disabled in beta");
  const firebaseAdmin = optionalFirebaseAdmin(env);
  const identity = new FirebaseIdentityProvider(
    runtimeSecret(env.FIREBASE_WEB_API_KEY, "FIREBASE_WEB_API_KEY"),
    fetch,
    firebaseAdmin,
  );
  const email = new ResendEmailProvider(
    runtimeSecret(env.RESEND_API_KEY, "RESEND_API_KEY", "local-disabled"),
    runtimeSecret(env.RESEND_FROM_EMAIL, "RESEND_FROM_EMAIL", "local@invalid.example"),
  );
  const preprod = env.BETA_MODE === "preproduction";
  return {
    db: env.DB,
    identity: preprod ? preproductionIdentity(identity, env.DB, env.PREPROD_ACCOUNT) : identity,
    email: preprod ? preproductionEmail(email, env.PREPROD_ACCOUNT, env.PREPROD_INBOX) : email,
    humanVerification: new TurnstileProvider(
      runtimeSecret(env.TURNSTILE_SECRET, "TURNSTILE_SECRET", "local-disabled"),
    ),
    activationPepper: runtimeSecret(
      env.AUTH_TOKEN_PEPPER,
      "AUTH_TOKEN_PEPPER",
      process.env.JWT_SECRET,
    ),
    sessionPepper: runtimeSecret(
      env.SESSION_TOKEN_PEPPER,
      "SESSION_TOKEN_PEPPER",
      process.env.JWT_SECRET,
    ),
  };
}

export async function getSessionRuntime() {
  const { env } = await getCloudflareContext({ async: true });
  return {
    db: env.DB,
    sessionPepper: runtimeSecret(
      env.SESSION_TOKEN_PEPPER,
      "SESSION_TOKEN_PEPPER",
      process.env.JWT_SECRET,
    ),
  };
}

function runtimeSecret(value: string | undefined, name: string, localFallback?: string): string {
  const resolved = value ?? process.env[name];
  if (resolved) return resolved;
  if (process.env.NODE_ENV !== "production" && localFallback) return localFallback;
  throw new Error(`Missing Cloudflare secret: ${name}`);
}

function optionalFirebaseAdmin(env: CloudflareEnv) {
  const projectId = env.FIREBASE_PROJECT_ID ?? process.env.FIREBASE_PROJECT_ID;
  const clientEmail = env.FIREBASE_CLIENT_EMAIL ?? process.env.FIREBASE_CLIENT_EMAIL;
  const privateKey = env.FIREBASE_PRIVATE_KEY ?? process.env.FIREBASE_PRIVATE_KEY;
  if (projectId && clientEmail && privateKey) return { projectId, clientEmail, privateKey };
  if (process.env.NODE_ENV !== "production") return undefined;

  required(projectId, "FIREBASE_PROJECT_ID");
  required(clientEmail, "FIREBASE_CLIENT_EMAIL");
  required(privateKey, "FIREBASE_PRIVATE_KEY");
  return undefined;
}

function required(value: string | undefined, name: string): asserts value is string {
  if (!value) throw new Error(`Missing Cloudflare secret: ${name}`);
}
