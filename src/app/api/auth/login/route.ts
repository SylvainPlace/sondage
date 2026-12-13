import { createLoginHandler } from "@/features/auth/server/login-http";
import { getLoginRuntime } from "@/features/auth/server/runtime";
import { enforceAuthRateLimit } from "@/lib/security/auth-rate-limit";

export async function POST(request: Request): Promise<Response> {
  const runtime = await getLoginRuntime();
  const limited = await enforceAuthRateLimit(request, {
    db: runtime.db,
    pepper: runtime.sessionPepper,
    action: "login",
    limit: 10,
    windowSeconds: 15 * 60,
  });
  if (limited) return limited;
  return createLoginHandler({
    db: runtime.db,
    identity: runtime.identity,
    sessionPepper: runtime.sessionPepper,
    allowLocalAccountLinking: process.env.NODE_ENV !== "production",
  })(request);
}
