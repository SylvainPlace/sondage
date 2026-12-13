import { getSessionRuntime } from "@/features/auth/server/runtime";
import { createTaxonomiesHandler } from "@/features/taxonomies/server/taxonomies-http";

export async function GET(request: Request): Promise<Response> {
  const runtime = await getSessionRuntime();
  return createTaxonomiesHandler({
    db: runtime.db,
    sessionPepper: runtime.sessionPepper,
  })(request);
}
