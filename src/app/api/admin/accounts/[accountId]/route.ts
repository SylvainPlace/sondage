import { createAccountsAdminHandler } from "@/features/admin/server/accounts-admin-http";
import { getSessionRuntime } from "@/features/auth/server/runtime";

export async function PATCH(request: Request): Promise<Response> {
  const runtime = await getSessionRuntime();
  return createAccountsAdminHandler(runtime)(request);
}
