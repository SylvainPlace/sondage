import { getSessionRuntime } from "@/features/auth/server/runtime";
import { createCockpitHandler } from "@/features/cockpit/server/cockpit-http";

export async function GET(request: Request): Promise<Response> {
  const runtime = await getSessionRuntime();
  return createCockpitHandler({ db: runtime.db, sessionPepper: runtime.sessionPepper })(request);
}
