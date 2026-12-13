import { createActivityConfirmationHandler } from "@/features/activities/server/activity-confirmation-http";
import { getSessionRuntime } from "@/features/auth/server/runtime";

async function handle(request: Request): Promise<Response> {
  const runtime = await getSessionRuntime();
  return createActivityConfirmationHandler({
    db: runtime.db,
    sessionPepper: runtime.sessionPepper,
  })(request);
}

export const POST = handle;
