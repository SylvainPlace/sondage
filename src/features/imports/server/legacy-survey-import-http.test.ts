// @vitest-environment node

import { readFile } from "node:fs/promises";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { AccountRepository } from "@/features/accounts/server/account-repository";
import { SessionRepository } from "@/features/accounts/server/session-repository";
import { issueSession, type IssuedSession } from "@/features/accounts/server/session-service";
import { createD1TestDatabase, type D1TestDatabase } from "@/test/d1";

import { createLegacySurveyImportHandler } from "./legacy-survey-import-http";

describe("POST /api/admin/imports/historical-survey", () => {
  let database: D1TestDatabase;
  let source: string;
  let admin: IssuedSession;
  let alumni: IssuedSession;

  beforeEach(async () => {
    database = await createD1TestDatabase();
    source = await readFile(
      path.join(process.cwd(), "src/features/imports/server/fixtures/legacy-survey.csv"),
      "utf8",
    );
    const accounts = new AccountRepository(database.db);
    await accounts.createEligible({
      id: "account_admin",
      email: "admin@example.org",
      role: "admin",
      now: "2026-09-21T08:00:00.000Z",
    });
    await accounts.activate("account_admin", "firebase_admin", "2026-09-21T08:01:00.000Z");
    await accounts.createEligible({
      id: "account_alumni",
      email: "alumni@example.org",
      now: "2026-09-21T08:00:00.000Z",
    });
    await accounts.activate("account_alumni", "firebase_alumni", "2026-09-21T08:01:00.000Z");
    admin = await createSession("account_admin", "2026-09-21T09:55:00.000Z");
    alumni = await createSession("account_alumni", "2026-09-21T09:55:00.000Z");
  });

  afterEach(async () => database.dispose());

  it("allows only a recently reauthenticated administrator and returns the comparison report", async () => {
    const handler = createLegacySurveyImportHandler({
      db: database.db,
      sessionPepper: "session-pepper",
      now: () => new Date("2026-09-21T10:00:00.000Z"),
      createBatchId: () => "import_http_1",
      createResponseId: (rowNumber) => `legacy_http_${rowNumber}`,
    });
    const body = {
      sourceName: "historique.csv",
      surveyObservedOn: "2026-09-01",
      source,
      reference: {
        rowCount: 2,
        salaryBands: { "45-50k€": 1, "Moins de 30k€": 1 },
        representativeSalaryMeanEuros: 37_500,
      },
    };

    expect((await handler(request(alumni, body))).status).toBe(403);
    const oldAdmin = await createSession(
      "account_admin",
      "2026-09-21T09:00:00.000Z",
      "2026-09-21T09:00:00.000Z",
    );
    expect((await handler(request(oldAdmin, body))).status).toBe(428);

    const response = await handler(request(admin, body));
    expect(response.status).toBe(201);
    await expect(response.json()).resolves.toMatchObject({
      batchId: "import_http_1",
      imported: 2,
      comparison: { matchesReference: true },
    });
    const audit = await database.db
      .prepare(
        "SELECT actor_account_id, target_id, metadata_json FROM admin_audit_log WHERE action = 'historical_survey.import'",
      )
      .first<{ actor_account_id: string; target_id: string; metadata_json: string }>();
    expect(audit).toMatchObject({
      actor_account_id: "account_admin",
      target_id: "import_http_1",
    });
    expect(JSON.parse(audit!.metadata_json)).toMatchObject({ result: "success", imported: 2 });
  });

  async function createSession(accountId: string, now: string, authenticatedAt = now) {
    return issueSession(new SessionRepository(database.db), {
      accountId,
      pepper: "session-pepper",
      now: new Date(now),
      authenticatedAt: new Date(authenticatedAt),
    });
  }
});

function request(session: IssuedSession, body: object): Request {
  return new Request("https://alumni.test/api/admin/imports/historical-survey", {
    method: "POST",
    headers: {
      cookie: `__Host-alumni_session=${session.token}; __Host-alumni_csrf=${session.csrfToken}`,
      origin: "https://alumni.test",
      "x-csrf-token": session.csrfToken,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });
}
