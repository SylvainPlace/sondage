import { getAuthRuntime } from "@/features/auth/server/runtime";
import { createDeletionHandler } from "@/features/deletion/server/deletion-http";

export async function POST(request: Request) {
  const runtime = await getAuthRuntime();
  return createDeletionHandler({
    db: runtime.db,
    sessionPepper: runtime.sessionPepper,
    identity: runtime.identity,
  })(request);
}
