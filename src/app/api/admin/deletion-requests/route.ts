import { getSessionRuntime } from "@/features/auth/server/runtime";
import { createDeletionHandler } from "@/features/deletion/server/deletion-http";

export async function GET(request: Request) {
  const runtime = await getSessionRuntime();
  return createDeletionHandler({ db: runtime.db, sessionPepper: runtime.sessionPepper })(request);
}
