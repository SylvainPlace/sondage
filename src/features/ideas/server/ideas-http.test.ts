// @vitest-environment node

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { AccountRepository } from "@/features/accounts/server/account-repository";
import { SessionRepository } from "@/features/accounts/server/session-repository";
import { issueSession, type IssuedSession } from "@/features/accounts/server/session-service";
import { createD1TestDatabase, type D1TestDatabase } from "@/test/d1";

import { createIdeasHandler } from "./ideas-http";

describe("boîte à idées liée aux comptes", () => {
  let database: D1TestDatabase;
  let alice: IssuedSession;
  let bob: IssuedSession;
  let admin: IssuedSession;

  beforeEach(async () => {
    database = await createD1TestDatabase();
    await createAccount("account_alice", "alice@example.org", "Alice", "alumni");
    await createAccount("account_bob", "bob@example.org", "Bob", "alumni");
    await createAccount("account_admin", "admin@example.org", "Admin", "admin");
    alice = await createSession("account_alice");
    bob = await createSession("account_bob");
    admin = await createSession("account_admin");
  });

  afterEach(async () => database.dispose());

  it("creates an idea for the current account and ignores a forged owner", async () => {
    const handler = createIdeasHandler({
      ...dependencies(),
      createIdeaId: () => "idea_alice",
    });

    const created = await handler(
      sessionRequest(alice, "POST", "/api/ideas", {
        title: "Un annuaire des expertises",
        description: "Pour mieux retrouver les alumni disponibles.",
        isPublic: true,
        authorAccountId: "account_bob",
        authorEmail: "bob@example.org",
      }),
    );
    expect(created.status).toBe(201);
    await expect(created.json()).resolves.toEqual({
      idea: expect.objectContaining({
        id: "idea_alice",
        author: { label: "Alice", isCurrentAccount: true },
      }),
    });

    const listedForBob = await handler(sessionRequest(bob, "GET", "/api/ideas"));
    await expect(listedForBob.json()).resolves.toEqual({
      ideas: [
        expect.objectContaining({
          id: "idea_alice",
          author: { label: "Alice", isCurrentAccount: false },
          canEdit: false,
        }),
      ],
    });
  });

  it("shows public ideas and the account's own private ideas only", async () => {
    await insertIdea("idea_public", "Publique", "account_bob", true);
    await insertIdea("idea_private_alice", "Brouillon Alice", "account_alice", false);
    await insertIdea("idea_private_bob", "Brouillon Bob", "account_bob", false);
    const handler = createIdeasHandler(dependencies());

    const response = await handler(sessionRequest(alice, "GET", "/api/ideas"));
    const body = (await response.json()) as { ideas: Array<{ id: string }> };

    expect(response.status).toBe(200);
    expect(body.ideas.map((idea) => idea.id).sort()).toEqual(["idea_private_alice", "idea_public"]);
  });

  it("allows only the author to edit or delete an idea", async () => {
    await insertIdea("idea_alice", "Titre initial", "account_alice", true);
    const handler = createIdeasHandler(dependencies());

    expect(
      (
        await handler(
          sessionRequest(bob, "PATCH", "/api/ideas/idea_alice", {
            title: "Titre détourné",
          }),
        )
      ).status,
    ).toBe(403);
    const updated = await handler(
      sessionRequest(alice, "PATCH", "/api/ideas/idea_alice", {
        title: "Titre affiné",
        description: "Description révisée",
        isPublic: true,
      }),
    );
    expect(updated.status).toBe(200);
    await expect(updated.json()).resolves.toEqual({
      idea: expect.objectContaining({ id: "idea_alice", title: "Titre affiné", canEdit: true }),
    });
    expect((await handler(sessionRequest(bob, "DELETE", "/api/ideas/idea_alice"))).status).toBe(
      403,
    );
    expect((await handler(sessionRequest(alice, "DELETE", "/api/ideas/idea_alice"))).status).toBe(
      204,
    );
  });

  it("counts one concurrent vote per account and lets that account withdraw it", async () => {
    await insertIdea("idea_vote", "Vote unique", "account_bob", true);
    const handler = createIdeasHandler(dependencies());

    const votes = await Promise.all([
      handler(sessionRequest(alice, "PUT", "/api/ideas/idea_vote/vote")),
      handler(sessionRequest(alice, "PUT", "/api/ideas/idea_vote/vote")),
    ]);
    expect(votes.map((response) => response.status)).toEqual([200, 200]);
    const afterVote = await handler(sessionRequest(alice, "GET", "/api/ideas"));
    await expect(afterVote.json()).resolves.toEqual({
      ideas: [expect.objectContaining({ id: "idea_vote", upvoteCount: 1, hasVoted: true })],
    });

    expect(
      (await handler(sessionRequest(alice, "DELETE", "/api/ideas/idea_vote/vote"))).status,
    ).toBe(200);
    const afterWithdrawal = await handler(sessionRequest(alice, "GET", "/api/ideas"));
    await expect(afterWithdrawal.json()).resolves.toEqual({
      ideas: [expect.objectContaining({ id: "idea_vote", upvoteCount: 0, hasVoted: false })],
    });
  });

  it("labels an idea with no remaining author as Ancien membre", async () => {
    await insertIdea("idea_orphan", "Transmission", null, true);
    const handler = createIdeasHandler(dependencies());

    const response = await handler(sessionRequest(alice, "GET", "/api/ideas"));
    await expect(response.json()).resolves.toEqual({
      ideas: [
        expect.objectContaining({
          id: "idea_orphan",
          author: { label: "Ancien membre", isCurrentAccount: false },
        }),
      ],
    });
  });

  it("migrates matched emails idempotently and reports unmatched addresses without accounts", async () => {
    const handler = createIdeasHandler({
      ...dependencies(),
      createIdeaId: (legacyId) => `idea_${legacyId ?? "migrated"}`,
    });
    const payload = {
      sourceKey: "legacy-ideas-2026-09",
      ideas: [
        {
          legacyId: "legacy_1",
          title: "Mentorat express",
          description: "Des créneaux courts entre promotions.",
          authorEmail: " Alice@Example.org ",
          createdAt: "2025-03-04T10:00:00.000Z",
        },
        {
          legacyId: "legacy_2",
          title: "Idée orpheline",
          authorEmail: "unknown@example.org",
          createdAt: "2025-03-05T10:00:00.000Z",
        },
      ],
      votes: [
        { legacyIdeaId: "legacy_1", voterEmail: "bob@example.org" },
        { legacyIdeaId: "legacy_1", voterEmail: "missing@example.org" },
      ],
    };

    const first = await handler(sessionRequest(admin, "POST", "/api/admin/imports/ideas", payload));
    expect(first.status).toBe(200);
    const expectedReport = {
      sourceKey: "legacy-ideas-2026-09",
      receivedIdeas: 2,
      importedIdeas: 2,
      matchedAuthors: 1,
      unmatchedAuthors: ["unknown@example.org"],
      receivedVotes: 2,
      importedVotes: 1,
      unmatchedVoters: ["missing@example.org"],
      alreadyImported: false,
    };
    await expect(first.json()).resolves.toEqual(expectedReport);
    const second = await handler(
      sessionRequest(admin, "POST", "/api/admin/imports/ideas", payload),
    );
    await expect(second.json()).resolves.toEqual({ ...expectedReport, alreadyImported: true });

    const listed = await handler(sessionRequest(bob, "GET", "/api/ideas"));
    const body = (await listed.json()) as { ideas: Array<Record<string, unknown>> };
    expect(body.ideas).toHaveLength(2);
    expect(body.ideas).toContainEqual(
      expect.objectContaining({
        title: "Mentorat express",
        author: { label: "Alice", isCurrentAccount: false },
        upvoteCount: 1,
        hasVoted: true,
      }),
    );
    expect(body.ideas).toContainEqual(
      expect.objectContaining({
        title: "Idée orpheline",
        author: { label: "Ancien membre", isCurrentAccount: false },
      }),
    );
  });

  function dependencies() {
    return {
      db: database.db,
      sessionPepper: "session-pepper",
      now: () => new Date("2026-09-22T10:00:00.000Z"),
    };
  }

  async function createSession(accountId: string) {
    return issueSession(new SessionRepository(database.db), {
      accountId,
      pepper: "session-pepper",
      now: new Date("2026-09-22T09:55:00.000Z"),
      authenticatedAt: new Date("2026-09-22T09:55:00.000Z"),
    });
  }

  async function createAccount(
    id: string,
    email: string,
    displayName: string,
    role: "alumni" | "admin",
  ) {
    const accounts = new AccountRepository(database.db);
    await accounts.createEligible({ id, email, role, now: "2026-09-22T08:00:00.000Z" });
    await accounts.activate(id, `firebase_${id}`, "2026-09-22T08:05:00.000Z");
    await database.db
      .prepare(
        `INSERT INTO alumni_profile (account_id, display_name, created_at, updated_at)
         VALUES (?, ?, '2026-09-22T08:05:00.000Z', '2026-09-22T08:05:00.000Z')`,
      )
      .bind(id, displayName)
      .run();
  }

  async function insertIdea(
    id: string,
    title: string,
    authorAccountId: string | null,
    isPublic: boolean,
  ) {
    await database.db
      .prepare(
        `INSERT INTO idea (
           id, title, description, author_account_id, is_public,
           created_at, updated_at, upvote_count
         ) VALUES (?, ?, NULL, ?, ?, '2026-09-21T10:00:00.000Z',
                   '2026-09-21T10:00:00.000Z', 0)`,
      )
      .bind(id, title, authorAccountId, isPublic ? 1 : 0)
      .run();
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
