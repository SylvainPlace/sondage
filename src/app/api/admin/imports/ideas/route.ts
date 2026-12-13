import { getSessionRuntime } from "@/features/auth/server/runtime";
import { createIdeasHandler } from "@/features/ideas/server/ideas-http";

export async function POST(request: Request) {
  const runtime = await getSessionRuntime();
  return createIdeasHandler({ db: runtime.db, sessionPepper: runtime.sessionPepper })(request);
}
