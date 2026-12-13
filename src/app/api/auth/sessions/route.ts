import { createSessionsHandler } from "@/features/auth/server/sessions-http";
import { getSessionRuntime } from "@/features/auth/server/runtime";

async function handle(request: Request): Promise<Response> {
  const runtime = await getSessionRuntime();
  return createSessionsHandler({
    db: runtime.db,
    sessionPepper: runtime.sessionPepper,
  })(request);
}

export const HEAD = handle;
export const GET = handle;
export const DELETE = handle;
