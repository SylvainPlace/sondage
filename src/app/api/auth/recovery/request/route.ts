import { createPasswordRecoveryRequestHandler } from "@/features/auth/server/password-recovery-http";
import { getAuthRuntime } from "@/features/auth/server/runtime";
import { enforceAuthRateLimit } from "@/lib/security/auth-rate-limit";

export async function POST(request: Request): Promise<Response> {
  const runtime = await getAuthRuntime();
  const limited = await enforceAuthRateLimit(request, {
    db: runtime.db,
    pepper: runtime.sessionPepper,
    action: "recovery_request",
    limit: 5,
    windowSeconds: 60 * 60,
  });
  if (limited) return limited;
  return createPasswordRecoveryRequestHandler({
    db: runtime.db,
    email: runtime.email,
    humanVerification: runtime.humanVerification,
    pepper: runtime.activationPepper,
  })(request);
}
