import { getSessionRuntime } from "@/features/auth/server/runtime";
import { createStatisticsHandler } from "@/features/statistics/server/statistics-http";

export async function POST(request: Request): Promise<Response> {
  const runtime = await getSessionRuntime();
  return createStatisticsHandler({
    db: runtime.db,
    sessionPepper: runtime.sessionPepper,
  })(request);
}
