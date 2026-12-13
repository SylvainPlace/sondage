import { getSessionRuntime } from "@/features/auth/server/runtime";
import { createLegacySurveyImportHandler } from "@/features/imports/server/legacy-survey-import-http";

export async function POST(request: Request): Promise<Response> {
  const runtime = await getSessionRuntime();
  return createLegacySurveyImportHandler(runtime)(request);
}
