import { createPasswordRecoveryCompleteHandler } from "@/features/auth/server/password-recovery-http";
import { getAuthRuntime } from "@/features/auth/server/runtime";
import { enforceAuthRateLimit } from "@/lib/security/auth-rate-limit";

export async function POST(request: Request): Promise<Response> {
  const runtime = await getAuthRuntime();
  const limited = await enforceAuthRateLimit(request, {
    db: runtime.db,
    pepper: runtime.sessionPepper,
    action: "recovery_complete",
    limit: 10,
    windowSeconds: 15 * 60,
  });
  if (limited) return limited;
  return createPasswordRecoveryCompleteHandler({
    db: runtime.db,
    identity: runtime.identity,
    pepper: runtime.activationPepper,
  })(request);
}
