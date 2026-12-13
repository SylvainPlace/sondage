import { getSessionRuntime } from "@/features/auth/server/runtime";
import { createEmailAdminHandler } from "@/features/emails/server/email-admin-http";

export async function POST(request: Request): Promise<Response> {
  const runtime = await getSessionRuntime();
  return createEmailAdminHandler({ db: runtime.db, sessionPepper: runtime.sessionPepper })(request);
}
