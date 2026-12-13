import { createAccountsAdminHandler } from "@/features/admin/server/accounts-admin-http";
import { getAuthRuntime } from "@/features/auth/server/runtime";

export async function POST(request: Request): Promise<Response> {
  const runtime = await getAuthRuntime();
  return createAccountsAdminHandler({
    ...runtime,
    verificationPepper: runtime.activationPepper,
  })(request);
}

export async function PUT(request: Request): Promise<Response> {
  const runtime = await getAuthRuntime();
  return createAccountsAdminHandler({
    ...runtime,
    verificationPepper: runtime.activationPepper,
  })(request);
}
