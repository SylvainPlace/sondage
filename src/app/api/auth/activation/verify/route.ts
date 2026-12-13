import { createActivationVerifyHandler } from "@/features/auth/server/activation-verify-http";
import { getAuthRuntime } from "@/features/auth/server/runtime";
import { enforceAuthRateLimit } from "@/lib/security/auth-rate-limit";

export async function POST(request: Request): Promise<Response> {
  const runtime = await getAuthRuntime();
  const limited = await enforceAuthRateLimit(request, {
    db: runtime.db,
    pepper: runtime.sessionPepper,
    action: "activation_verify",
    limit: 10,
    windowSeconds: 10 * 60,
  });
  if (limited) return limited;
  return createActivationVerifyHandler({
    db: runtime.db,
    pepper: runtime.activationPepper,
  })(request);
}
