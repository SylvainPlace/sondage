import { enforceAuthRateLimit } from "@/lib/security/auth-rate-limit";
import { createReauthenticationHandler } from "@/features/auth/server/reauthentication-http";
import { getLoginRuntime } from "@/features/auth/server/runtime";

async function handle(request: Request): Promise<Response> {
  const runtime = await getLoginRuntime();
  if (request.method === "POST") {
    const limited = await enforceAuthRateLimit(request, {
      db: runtime.db,
      pepper: runtime.sessionPepper,
      action: "reauthenticate",
      limit: 10,
      windowSeconds: 15 * 60,
    });
    if (limited) return limited;
  }
  return createReauthenticationHandler({
    db: runtime.db,
    identity: runtime.identity,
    sessionPepper: runtime.sessionPepper,
  })(request);
}

export const GET = handle;
export const POST = handle;
