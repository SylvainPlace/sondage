import { getSessionRuntime } from "@/features/auth/server/runtime";
import { createTaxonomyAdminHandler } from "@/features/taxonomies/server/taxonomy-admin-http";

export async function GET(request: Request): Promise<Response> {
  const runtime = await getSessionRuntime();
  return createTaxonomyAdminHandler({ db: runtime.db, sessionPepper: runtime.sessionPepper })(
    request,
  );
}

export async function POST(request: Request): Promise<Response> {
  const runtime = await getSessionRuntime();
  return createTaxonomyAdminHandler({ db: runtime.db, sessionPepper: runtime.sessionPepper })(
    request,
  );
}
