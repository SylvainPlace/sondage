import { getCloudflareContext } from "@opennextjs/cloudflare";

import {
  FirebaseIdentityProvider,
  ResendEmailProvider,
  TurnstileProvider,
} from "@/lib/services/cloud-providers";

export async function getAuthRuntime() {
  const { env } = await getCloudflareContext({ async: true });
  const firebaseAdmin = optionalFirebaseAdmin(env);
  return {
    db: env.DB,
    identity: new FirebaseIdentityProvider(
      runtimeSecret(env.FIREBASE_WEB_API_KEY, "FIREBASE_WEB_API_KEY"),
      fetch,
      firebaseAdmin,
    ),
    email: new ResendEmailProvider(
      runtimeSecret(env.RESEND_API_KEY, "RESEND_API_KEY", "local-disabled"),
      runtimeSecret(env.RESEND_FROM_EMAIL, "RESEND_FROM_EMAIL", "local@invalid.example"),
    ),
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
