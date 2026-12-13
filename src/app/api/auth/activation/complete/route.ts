import { createActivationCompleteHandler } from "@/features/auth/server/activation-complete-http";
import { getAuthRuntime } from "@/features/auth/server/runtime";
import { enforceAuthRateLimit } from "@/lib/security/auth-rate-limit";

export async function POST(request: Request): Promise<Response> {
  const runtime = await getAuthRuntime();
  const limited = await enforceAuthRateLimit(request, {
    db: runtime.db,
    pepper: runtime.sessionPepper,
    action: "activation_complete",
    limit: 5,
    windowSeconds: 15 * 60,
  });
  if (limited) return limited;
  return createActivationCompleteHandler({
    db: runtime.db,
    identity: runtime.identity,
    activationPepper: runtime.activationPepper,
    sessionPepper: runtime.sessionPepper,
  })(request);
}
