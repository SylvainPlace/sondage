import { getSessionRuntime } from "@/features/auth/server/runtime";
import { createIdeasHandler } from "@/features/ideas/server/ideas-http";

async function handle(request: Request) {
  const runtime = await getSessionRuntime();
  return createIdeasHandler({ db: runtime.db, sessionPepper: runtime.sessionPepper })(request);
}

export const PATCH = handle;
export const DELETE = handle;
