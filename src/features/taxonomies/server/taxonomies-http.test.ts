// @vitest-environment node

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { AccountRepository } from "@/features/accounts/server/account-repository";
import { SessionRepository } from "@/features/accounts/server/session-repository";
import { issueSession, type IssuedSession } from "@/features/accounts/server/session-service";
import { createWhitelistHttpHandler } from "@/features/accounts/server/whitelist-http";
import { createD1TestDatabase, type D1TestDatabase } from "@/test/d1";

import { createTaxonomiesHandler } from "./taxonomies-http";

describe("/api/taxonomies", () => {
  let database: D1TestDatabase;
  let session: IssuedSession;

  beforeEach(async () => {
    database = await createD1TestDatabase();
    const importWhitelist = createWhitelistHttpHandler({
      db: database.db,
      createId: () => "account_alice",
    });
    await importWhitelist(
      jsonRequest("https://alumni.test/api/admin/accounts/import", "POST", {
        emails: ["alice@example.org"],
      }),
    );
    await new AccountRepository(database.db).activate(
      "account_alice",
      "firebase_alice",
      "2026-09-20T08:00:00.000Z",
    );
    session = await issueSession(new SessionRepository(database.db), {
      accountId: "account_alice",
      pepper: "session-pepper",
      now: new Date("2026-09-20T09:00:00.000Z"),
    });
  });

  afterEach(async () => database.dispose());

  it("serves active categories in deterministic parent-child order", async () => {
    await database.db
      .prepare("UPDATE taxonomy_category SET active = 0 WHERE id = 'occupation_frontend'")
      .run();
    const handler = createTaxonomiesHandler({
      db: database.db,
      sessionPepper: "session-pepper",
      now: () => new Date("2026-09-20T10:00:00.000Z"),
    });

    const response = await handler(authenticatedRequest("GET", session));
    const result = await response.json();

    expect(response.status).toBe(200);
    expect(result.taxonomies.domains[0]).toMatchObject({
      id: "domain_product",
      label: "Produit",
      occupations: [
        { id: "occupation_product_manager", label: "Product Manager" },
        { id: "occupation_product_owner", label: "Product Owner" },
        { id: "occupation_product_designer", label: "Product Designer" },
        { id: "occupation_product_other", label: "Autre" },
      ],
    });
    expect(result.taxonomies.domains).toContainEqual(
      expect.objectContaining({
        id: "domain_software",
        occupations: expect.arrayContaining([{ id: "occupation_software_other", label: "Autre" }]),
      }),
    );
    const software = result.taxonomies.domains.find(
      (domain: { id: string }) => domain.id === "domain_software",
    );
    expect(software.occupations).not.toContainEqual(
      expect.objectContaining({ id: "occupation_frontend" }),
    );
    expect(result.taxonomies.sectors).toContainEqual({
      id: "sector_health_hospital",
      label: "Hôpital et soins",
      parentId: "sector_health",
    });
    expect(result.taxonomies.benefits).toContainEqual({
      id: "benefit_remote",
      label: "Télétravail",
      valueType: "count",
      defaultUnit: "days_per_week",
    });
  });

  it("resolves an exact alias deterministically", async () => {
    const handler = createTaxonomiesHandler({
      db: database.db,
      sessionPepper: "session-pepper",
      now: () => new Date("2026-09-20T10:00:00.000Z"),
    });

    const response = await handler(
      authenticatedRequest("POST", session, {
        kind: "benefit",
        rawValue: "  Tïcket   resto  ",
      }),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      resolution: {
        status: "matched",
        matchMode: "exact",
        rawValue: "  Tïcket   resto  ",
        category: { id: "benefit_meal", label: "Tickets restaurant" },
      },
    });
  });

  it("presents an approximate alias as an unconfirmed suggestion", async () => {
    const handler = createTaxonomiesHandler({
      db: database.db,
      sessionPepper: "session-pepper",
    });

    const response = await handler(
      authenticatedRequest("POST", session, { kind: "sector", rawValue: "Hôpital" }),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      resolution: {
        status: "suggestion",
        rawValue: "Hôpital",
        suggestedCategory: { id: "sector_health_hospital", label: "Hôpital et soins" },
      },
    });
  });

  it("applies an approximate alias only after explicit acceptance", async () => {
    const handler = createTaxonomiesHandler({
      db: database.db,
      sessionPepper: "session-pepper",
    });

    const response = await handler(
      authenticatedRequest("POST", session, {
        kind: "sector",
        rawValue: "Hôpital",
        decision: "accept",
      }),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      resolution: {
        status: "matched",
        matchMode: "confirmed_suggestion",
        rawValue: "Hôpital",
        category: { id: "sector_health_hospital", label: "Hôpital et soins" },
      },
    });
  });

  it("keeps the raw value and the other category when a suggestion is declined", async () => {
    const handler = createTaxonomiesHandler({
      db: database.db,
      sessionPepper: "session-pepper",
      now: () => new Date("2026-09-20T10:00:00.000Z"),
      createProposalId: () => "proposal_alice_1",
    });

    const response = await handler(
      authenticatedRequest("POST", session, {
        kind: "sector",
        rawValue: "  Hôpital  ",
        decision: "decline",
      }),
    );

    expect(response.status).toBe(201);
    await expect(response.json()).resolves.toEqual({
      resolution: {
        status: "proposed",
        rawValue: "  Hôpital  ",
        category: { id: "sector_other", label: "Autre" },
        proposalId: "proposal_alice_1",
      },
    });
  });

  it("creates a qualification proposal for a genuinely absent value", async () => {
    const handler = createTaxonomiesHandler({
      db: database.db,
      sessionPepper: "session-pepper",
      now: () => new Date("2026-09-20T10:00:00.000Z"),
      createProposalId: () => "proposal_alice_2",
    });

    const response = await handler(
      authenticatedRequest("POST", session, {
        kind: "domain",
        rawValue: "Informatique quantique responsable",
      }),
    );

    expect(response.status).toBe(201);
    await expect(response.json()).resolves.toEqual({
      resolution: {
        status: "proposed",
        rawValue: "Informatique quantique responsable",
        category: { id: "domain_other", label: "Autre" },
        proposalId: "proposal_alice_2",
      },
    });
  });
});

function authenticatedRequest(method: "GET" | "POST", session: IssuedSession, body?: object) {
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
  return new Request("https://alumni.test/api/taxonomies", init);
}

function jsonRequest(url: string, method: string, body: object): Request {
  return new Request(url, {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}
