// @vitest-environment node

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { AccountRepository } from "@/features/accounts/server/account-repository";
import { SessionRepository } from "@/features/accounts/server/session-repository";
import { issueSession, type IssuedSession } from "@/features/accounts/server/session-service";
import { createD1TestDatabase, type D1TestDatabase } from "@/test/d1";

import { createTaxonomyAdminHandler } from "./taxonomy-admin-http";

describe("administration des taxonomies", () => {
  let database: D1TestDatabase;
  let admin: IssuedSession;

  beforeEach(async () => {
    database = await createD1TestDatabase();
    await createAccount("account_admin", "admin@example.org", "admin");
    await createAccount("account_alice", "alice@example.org", "alumni");
    admin = await issueSession(new SessionRepository(database.db), {
      accountId: "account_admin",
      pepper: "session-pepper",
      now: new Date("2026-09-22T09:55:00.000Z"),
      authenticatedAt: new Date("2026-09-22T09:55:00.000Z"),
    });
  });

  afterEach(async () => database.dispose());

  it("filters pending proposals by taxonomy kind without exposing individual compensation", async () => {
    await insertProposal("proposal_sector", "sector", "Économie circulaire");
    await insertProposal("proposal_job", "occupation", "Prompt engineer");
    const handler = createTaxonomyAdminHandler(dependencies());

    const response = await handler(adminRequest("GET", "/api/admin/taxonomies?kind=sector"));
    const body = (await response.json()) as Record<string, unknown>;

    expect(response.status).toBe(200);
    expect(body.proposals).toEqual([
      expect.objectContaining({
        id: "proposal_sector",
        kind: "sector",
        rawValue: "Économie circulaire",
        status: "pending",
      }),
    ]);
    expect(JSON.stringify(body)).not.toMatch(/compensation|salary|employer|amountMinor/i);
  });

  it("maps, creates, excludes or dismisses a proposal through explicit audited decisions", async () => {
    await insertProposal("proposal_map", "sector", "Hopital");
    await insertProposal("proposal_create", "occupation", "Prompt engineer");
    await insertProposal("proposal_non_stat", "benefit", "Goûter du vendredi");
    await insertProposal("proposal_dismiss", "domain", "???");
    const ids = ["decision_1", "decision_2", "decision_3", "decision_4"];
    const handler = createTaxonomyAdminHandler({
      ...dependencies(),
      createId: () => ids.shift() ?? "unexpected",
    });

    expect(
      (
        await handler(
          adminRequest("POST", "/api/admin/taxonomies/proposals/proposal_map/decision", {
            action: "map",
            categoryId: "sector_health_hospital",
            reason: "Correspondance validée",
          }),
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await handler(
          adminRequest("POST", "/api/admin/taxonomies/proposals/proposal_create/decision", {
            action: "create",
            category: {
              code: "prompt_engineer",
              label: "Prompt engineer",
              parentId: "domain_software",
            },
            reason: "Nouveau métier récurrent",
          }),
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await handler(
          adminRequest("POST", "/api/admin/taxonomies/proposals/proposal_non_stat/decision", {
            action: "non_statistical",
            reason: "Valeur trop spécifique",
          }),
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await handler(
          adminRequest("POST", "/api/admin/taxonomies/proposals/proposal_dismiss/decision", {
            action: "dismiss",
            reason: "Saisie inexploitable",
          }),
        )
      ).status,
    ).toBe(200);

    const overview = await handler(adminRequest("GET", "/api/admin/taxonomies?status=all"));
    const body = (await overview.json()) as {
      proposals: Array<{ id: string; status: string; mappedCategoryId: string | null }>;
      categories: Array<{ id: string; parentId: string | null }>;
    };
    expect(body.proposals).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "proposal_map",
          status: "mapped",
          mappedCategoryId: "sector_health_hospital",
        }),
        expect.objectContaining({ id: "proposal_create", status: "created" }),
        expect.objectContaining({ id: "proposal_non_stat", status: "non_statistical" }),
        expect.objectContaining({ id: "proposal_dismiss", status: "dismissed" }),
      ]),
    );
    expect(body.categories).toContainEqual(
      expect.objectContaining({ id: "decision_2_category", parentId: "domain_software" }),
    );
  });

  it("evolves a category label and aliases, then archives it without changing its stable id", async () => {
    const handler = createTaxonomyAdminHandler({
      ...dependencies(),
      createId: () => "alias_backend_engineer",
    });
    const response = await handler(
      adminRequest("PATCH", "/api/admin/taxonomies/categories/occupation_backend", {
        label: "Ingénieur backend",
        aliases: [{ value: "Backend engineer", matchMode: "exact" }],
        active: false,
        reason: "Libellé harmonisé puis catégorie archivée",
      }),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      category: expect.objectContaining({
        id: "occupation_backend",
        label: "Ingénieur backend",
        active: false,
      }),
    });
    const overview = await handler(adminRequest("GET", "/api/admin/taxonomies?status=all"));
    await expect(overview.json()).resolves.toEqual(
      expect.objectContaining({
        categories: expect.arrayContaining([
          expect.objectContaining({
            id: "occupation_backend",
            aliases: [expect.objectContaining({ value: "backend engineer" })],
          }),
        ]),
      }),
    );
  });

  it("previews, confirms and reverses a retroactive reclassification transactionally", async () => {
    await database.db
      .prepare(
        `INSERT INTO professional_activity (
           id, account_id, occupation_category_id, employer_name, started_on, is_primary,
           created_at, updated_at
         ) VALUES ('activity_1', 'account_alice', 'occupation_backend', 'Secret Corp',
                   '2025-01-01', 1, '2025-01-01T00:00:00.000Z', '2025-01-01T00:00:00.000Z')`,
      )
      .run();
    const ids = ["operation_1", "change_1", "audit_1", "change_2", "audit_2"];
    const handler = createTaxonomyAdminHandler({
      ...dependencies(),
      createId: () => ids.shift() ?? "unexpected",
    });

    const preview = await handler(
      adminRequest("POST", "/api/admin/taxonomies/reclassifications/preview", {
        previousCategoryId: "occupation_backend",
        newCategoryId: "occupation_frontend",
      }),
    );
    expect(preview.status).toBe(200);
    await expect(preview.json()).resolves.toEqual({
      preview: {
        previousCategory: { id: "occupation_backend", label: "Développeur backend" },
        newCategory: { id: "occupation_frontend", label: "Développeur frontend" },
        affectedCount: 1,
        examples: [{ source: "professional_activity", value: "Développeur backend" }],
      },
    });

    const confirm = await handler(
      adminRequest("POST", "/api/admin/taxonomies/reclassifications", {
        previousCategoryId: "occupation_backend",
        newCategoryId: "occupation_frontend",
        reason: "Fusion éditoriale",
      }),
    );
    expect(confirm.status).toBe(201);
    await expect(confirm.json()).resolves.toEqual({
      operation: expect.objectContaining({
        id: "operation_1",
        affectedCount: 1,
        status: "applied",
      }),
    });
    expect((await activityCategory())?.occupation_category_id).toBe("occupation_frontend");
    const journalAfterConfirmation = await handler(
      adminRequest("GET", "/api/admin/taxonomies?kind=occupation&status=all"),
    );
    await expect(journalAfterConfirmation.json()).resolves.toEqual(
      expect.objectContaining({
        reclassifications: [
          expect.objectContaining({
            id: "operation_1",
            previousCategoryId: "occupation_backend",
            newCategoryId: "occupation_frontend",
            actorAccountId: "account_admin",
            occurredAt: "2026-09-22T10:00:00.000Z",
            reason: "Fusion éditoriale",
          }),
        ],
      }),
    );

    const reversal = await handler(
      adminRequest("POST", "/api/admin/taxonomies/reclassifications/operation_1/reversal", {
        reason: "Décision annulée",
      }),
    );
    expect(reversal.status).toBe(200);
    await expect(reversal.json()).resolves.toEqual({
      operation: expect.objectContaining({ id: "operation_1", status: "reversed" }),
    });
    expect((await activityCategory())?.occupation_category_id).toBe("occupation_backend");
    const journalAfterReversal = await handler(
      adminRequest("GET", "/api/admin/taxonomies?kind=occupation&status=all"),
    );
    await expect(journalAfterReversal.json()).resolves.toEqual(
      expect.objectContaining({
        reclassifications: [
          expect.objectContaining({
            id: "operation_1",
            status: "reversed",
            reversalReason: "Décision annulée",
          }),
        ],
      }),
    );
  });

  it("requires the administrator role and recent reauthentication", async () => {
    const alumni = await issueSession(new SessionRepository(database.db), {
      accountId: "account_alice",
      pepper: "session-pepper",
      now: new Date("2026-09-22T09:55:00.000Z"),
      authenticatedAt: new Date("2026-09-22T09:55:00.000Z"),
    });
    const staleAdmin = await issueSession(new SessionRepository(database.db), {
      accountId: "account_admin",
      pepper: "session-pepper",
      now: new Date("2026-09-22T09:55:00.000Z"),
      authenticatedAt: new Date("2026-09-22T09:00:00.000Z"),
    });
    const handler = createTaxonomyAdminHandler(dependencies());

    expect((await handler(sessionRequest(alumni, "GET", "/api/admin/taxonomies"))).status).toBe(
      403,
    );
    expect((await handler(sessionRequest(staleAdmin, "GET", "/api/admin/taxonomies"))).status).toBe(
      428,
    );
  });

  function dependencies() {
    return {
      db: database.db,
      sessionPepper: "session-pepper",
      now: () => new Date("2026-09-22T10:00:00.000Z"),
    };
  }

  function adminRequest(method: string, path: string, body?: object) {
    return sessionRequest(admin, method, path, body);
  }

  async function createAccount(id: string, email: string, role: "admin" | "alumni") {
    const accounts = new AccountRepository(database.db);
    await accounts.createEligible({ id, email, role, now: "2026-09-22T08:00:00.000Z" });
    await accounts.activate(id, `firebase_${id}`, "2026-09-22T08:05:00.000Z");
  }

  async function insertProposal(id: string, kind: string, rawValue: string) {
    await database.db
      .prepare(
        `INSERT INTO taxonomy_proposal (
           id, kind, submitted_by_account_id, raw_value, normalized_value, submitted_at
         ) VALUES (?, ?, 'account_alice', ?, lower(?), '2026-09-22T08:30:00.000Z')`,
      )
      .bind(id, kind, rawValue, rawValue)
      .run();
  }

  async function activityCategory() {
    return database.db
      .prepare("SELECT occupation_category_id FROM professional_activity WHERE id = 'activity_1'")
      .first<{ occupation_category_id: string }>();
  }
});

function sessionRequest(session: IssuedSession, method: string, path: string, body?: object) {
  const init: RequestInit = {
    method,
    headers: {
      cookie: `__Host-alumni_session=${session.token}; __Host-alumni_csrf=${session.csrfToken}`,
      origin: "https://alumni.test",
      "x-csrf-token": session.csrfToken,
      "content-type": "application/json",
    },
  };
  if (body) init.body = JSON.stringify(body);
  return new Request(`https://alumni.test${path}`, init);
}
