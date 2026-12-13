import { getSessionRuntime } from "@/features/auth/server/runtime";
import { createDeletionHandler } from "@/features/deletion/server/deletion-http";

async function handle(request: Request) {
  const runtime = await getSessionRuntime();
  return createDeletionHandler({ db: runtime.db, sessionPepper: runtime.sessionPepper })(request);
}

export const GET = handle;
export const POST = handle;
export const DELETE = handle;
