import type { D1Database, D1PreparedStatement } from "@cloudflare/workers-types";

import { SessionRepository } from "@/features/accounts/server/session-repository";
import { authenticateSession } from "@/features/accounts/server/session-service";
import { isRecentAuthentication } from "@/features/auth/server/reauthentication-http";
import { hashOpaqueToken } from "@/lib/security/opaque-token";

interface IdeasDependencies {
  db: D1Database;
  sessionPepper: string;
  now?: () => Date;
  createIdeaId?: (legacyId?: string) => string;
  createAuditId?: () => string;
}

interface IdeaRow {
  id: string;
  title: string;
  description: string | null;
  author_account_id: string | null;
  author_status: string | null;
  author_name: string | null;
  is_public: number;
  created_at: string;
  updated_at: string;
  upvote_count: number;
  has_voted: number;
}

interface LegacyIdeaInput {
  legacyId: string;
  title: string;
  description: string | null;
  authorEmail: string | null;
  createdAt: string;
  isPublic: boolean;
}

interface LegacyVoteInput {
  legacyIdeaId: string;
  voterEmail: string;
  createdAt: string;
}

export function createIdeasHandler(dependencies: IdeasDependencies) {
  const now = dependencies.now ?? (() => new Date());
  const createIdeaId =
    dependencies.createIdeaId ?? ((legacyId?: string) => `idea_${legacyId ?? crypto.randomUUID()}`);
  const createAuditId = dependencies.createAuditId ?? (() => `admin_audit_${crypto.randomUUID()}`);

  return async function handleIdeas(request: Request): Promise<Response> {
    const cookies = parseCookies(request.headers.get("cookie"));
    const token = cookies.get("__Host-alumni_session");
    if (!token) return unauthorized();
    const session = await authenticateSession(
      new SessionRepository(dependencies.db),
      token,
      dependencies.sessionPepper,
      now(),
    );
    if (!session) return unauthorized();

    const pathname = new URL(request.url).pathname;
    if (request.method === "GET" && pathname === "/api/ideas") {
      return listIdeas(dependencies.db, session.accountId);
    }

    if (
      !(await hasValidCsrf(request, cookies, session.csrfTokenHash, dependencies.sessionPepper))
    ) {
      return Response.json({ error: { code: "csrf_failed" } }, { status: 403 });
    }

    if (request.method === "POST" && pathname === "/api/ideas") {
      return createIdea(request, dependencies.db, session.accountId, now(), createIdeaId);
    }

    const voteIdeaId = pathMatch(pathname, /^\/api\/ideas\/([^/]+)\/vote$/);
    if (voteIdeaId && (request.method === "PUT" || request.method === "DELETE")) {
      return changeVote(
        dependencies.db,
        voteIdeaId,
        session.accountId,
        request.method === "PUT",
        now(),
      );
    }

    const ideaId = pathMatch(pathname, /^\/api\/ideas\/([^/]+)$/);
    if (ideaId && request.method === "PATCH") {
      return updateIdea(request, dependencies.db, ideaId, session.accountId, now());
    }
    if (ideaId && request.method === "DELETE") {
      return deleteIdea(dependencies.db, ideaId, session.accountId);
    }

    if (request.method === "POST" && pathname === "/api/admin/imports/ideas") {
      if (session.role !== "admin") return forbidden("admin_required");
      if (!isRecentAuthentication(session.authenticatedAt, now())) {
        return Response.json({ error: { code: "reauthentication_required" } }, { status: 428 });
      }
      return migrateIdeas(
        request,
        dependencies.db,
        session.accountId,
        now(),
        createIdeaId,
        createAuditId,
      );
    }

    return new Response(null, { status: 405 });
  };
}

async function listIdeas(db: D1Database, accountId: string): Promise<Response> {
  const result = await db
    .prepare(
      `SELECT idea.id, idea.title, idea.description, idea.author_account_id,
              author.status AS author_status, profile.display_name AS author_name,
              idea.is_public, idea.created_at, idea.updated_at, idea.upvote_count,
              CASE WHEN own_vote.account_id IS NULL THEN 0 ELSE 1 END AS has_voted
       FROM idea
       LEFT JOIN account AS author ON author.id = idea.author_account_id
       LEFT JOIN alumni_profile AS profile ON profile.account_id = author.id
       LEFT JOIN idea_vote AS own_vote
         ON own_vote.idea_id = idea.id AND own_vote.account_id = ?
       WHERE idea.is_public = 1 OR idea.author_account_id = ?
       ORDER BY idea.upvote_count DESC, idea.created_at DESC, idea.id`,
    )
    .bind(accountId, accountId)
    .all<IdeaRow>();
  return Response.json({ ideas: result.results.map((row) => presentIdea(row, accountId)) });
}

async function createIdea(
  request: Request,
  db: D1Database,
  accountId: string,
  now: Date,
  createIdeaId: (legacyId?: string) => string,
): Promise<Response> {
  const body: unknown = await request.json().catch(() => null);
  const input = parseIdeaMutation(body, true);
  if (input instanceof Response) return input;
  const id = createIdeaId();
  const timestamp = now.toISOString();
  await db
    .prepare(
      `INSERT INTO idea (
         id, title, description, author_account_id, is_public,
         created_at, updated_at, upvote_count
       ) VALUES (?, ?, ?, ?, ?, ?, ?, 0)`,
    )
    .bind(
      id,
      input.title,
      input.description,
      accountId,
      input.isPublic ? 1 : 0,
      timestamp,
      timestamp,
    )
    .run();
  const idea = await findIdea(db, id, accountId);
  return Response.json({ idea: idea && presentIdea(idea, accountId) }, { status: 201 });
}

async function updateIdea(
  request: Request,
  db: D1Database,
  ideaId: string,
  accountId: string,
  now: Date,
): Promise<Response> {
  const existing = await findIdea(db, ideaId, accountId);
  if (!existing) return notFound();
  if (existing.author_account_id !== accountId) return forbidden("idea_owner_required");
  const body: unknown = await request.json().catch(() => null);
  const input = parseIdeaMutation(body, false, existing);
  if (input instanceof Response) return input;
  await db
    .prepare(
      `UPDATE idea SET title = ?, description = ?, is_public = ?, updated_at = ?
       WHERE id = ? AND author_account_id = ?`,
    )
    .bind(
      input.title,
      input.description,
      input.isPublic ? 1 : 0,
      now.toISOString(),
      ideaId,
      accountId,
    )
    .run();
  const idea = await findIdea(db, ideaId, accountId);
  return Response.json({ idea: idea && presentIdea(idea, accountId) });
}

async function deleteIdea(db: D1Database, ideaId: string, accountId: string): Promise<Response> {
  const idea = await findIdea(db, ideaId, accountId);
  if (!idea) return notFound();
  if (idea.author_account_id !== accountId) return forbidden("idea_owner_required");
  await db
    .prepare("DELETE FROM idea WHERE id = ? AND author_account_id = ?")
    .bind(ideaId, accountId)
    .run();
  return new Response(null, { status: 204 });
}

async function changeVote(
  db: D1Database,
  ideaId: string,
  accountId: string,
  addVote: boolean,
  now: Date,
): Promise<Response> {
  const idea = await findIdea(db, ideaId, accountId);
  if (!idea || (idea.is_public !== 1 && idea.author_account_id !== accountId)) return notFound();
  const voteStatement = addVote
    ? db
        .prepare(
          `INSERT INTO idea_vote (idea_id, account_id, created_at)
           VALUES (?, ?, ?) ON CONFLICT(idea_id, account_id) DO NOTHING`,
        )
        .bind(ideaId, accountId, now.toISOString())
    : db
        .prepare("DELETE FROM idea_vote WHERE idea_id = ? AND account_id = ?")
        .bind(ideaId, accountId);
  await db.batch([
    voteStatement,
    db
      .prepare(
        `UPDATE idea SET upvote_count = (
           SELECT COUNT(*) FROM idea_vote WHERE idea_id = ?
         ) WHERE id = ?`,
      )
      .bind(ideaId, ideaId),
  ]);
  const updated = await findIdea(db, ideaId, accountId);
  return Response.json({ idea: updated && presentIdea(updated, accountId) });
}

async function migrateIdeas(
  request: Request,
  db: D1Database,
  actorId: string,
  now: Date,
  createIdeaId: (legacyId?: string) => string,
  createAuditId: () => string,
): Promise<Response> {
  const body: unknown = await request.json().catch(() => null);
  const input = parseMigration(body);
  if (input instanceof Response) return input;
  const previous = await db
    .prepare("SELECT report_json FROM idea_migration_batch WHERE source_key = ?")
    .bind(input.sourceKey)
    .first<{ report_json: string }>();
  if (previous) {
    return Response.json({
      ...(JSON.parse(previous.report_json) as object),
      alreadyImported: true,
    });
  }

  const emails = new Set<string>();
  for (const idea of input.ideas)
    if (idea.authorEmail) emails.add(normalizeEmail(idea.authorEmail));
  for (const vote of input.votes) emails.add(normalizeEmail(vote.voterEmail));
  const accountByEmail = new Map<string, string>();
  for (const email of emails) {
    const account = await db
      .prepare(
        `SELECT id FROM account
         WHERE email_normalized = ? AND status NOT IN ('deleted', 'deletion_pending')`,
      )
      .bind(email)
      .first<{ id: string }>();
    if (account) accountByEmail.set(email, account.id);
  }

  const unmatchedAuthors = new Set<string>();
  const unmatchedVoters = new Set<string>();
  const ideaIdByLegacyId = new Map<string, string>();
  let matchedAuthors = 0;
  for (const idea of input.ideas) {
    ideaIdByLegacyId.set(idea.legacyId, createIdeaId(idea.legacyId));
    if (idea.authorEmail) {
      const email = normalizeEmail(idea.authorEmail);
      if (accountByEmail.has(email)) matchedAuthors += 1;
      else unmatchedAuthors.add(email);
    }
  }
  const uniqueVotes = new Map<string, { ideaId: string; accountId: string; createdAt: string }>();
  for (const vote of input.votes) {
    const email = normalizeEmail(vote.voterEmail);
    const accountId = accountByEmail.get(email);
    const ideaId = ideaIdByLegacyId.get(vote.legacyIdeaId);
    if (!accountId) unmatchedVoters.add(email);
    if (accountId && ideaId) {
      uniqueVotes.set(`${ideaId}:${accountId}`, { ideaId, accountId, createdAt: vote.createdAt });
    }
  }
  const report = {
    sourceKey: input.sourceKey,
    receivedIdeas: input.ideas.length,
    importedIdeas: input.ideas.length,
    matchedAuthors,
    unmatchedAuthors: [...unmatchedAuthors].sort(),
    receivedVotes: input.votes.length,
    importedVotes: uniqueVotes.size,
    unmatchedVoters: [...unmatchedVoters].sort(),
    alreadyImported: false,
  };
  const timestamp = now.toISOString();
  const statements: D1PreparedStatement[] = [
    db
      .prepare(
        `INSERT INTO idea_migration_batch (
           source_key, report_json, imported_by_account_id, imported_at
         ) VALUES (?, ?, ?, ?)`,
      )
      .bind(input.sourceKey, JSON.stringify(report), actorId, timestamp),
  ];
  for (const idea of input.ideas) {
    const ideaId = ideaIdByLegacyId.get(idea.legacyId);
    if (!ideaId) continue;
    const authorId = idea.authorEmail
      ? (accountByEmail.get(normalizeEmail(idea.authorEmail)) ?? null)
      : null;
    statements.push(
      db
        .prepare(
          `INSERT INTO idea (
             id, title, description, author_account_id, is_public,
             created_at, updated_at, upvote_count
           ) VALUES (?, ?, ?, ?, ?, ?, ?, 0)`,
        )
        .bind(
          ideaId,
          idea.title,
          idea.description,
          authorId,
          idea.isPublic ? 1 : 0,
          idea.createdAt,
          idea.createdAt,
        ),
      db
        .prepare(
          `INSERT INTO idea_legacy_mapping (source_key, legacy_idea_id, idea_id)
           VALUES (?, ?, ?)`,
        )
        .bind(input.sourceKey, idea.legacyId, ideaId),
    );
  }
  for (const vote of uniqueVotes.values()) {
    statements.push(
      db
        .prepare(
          `INSERT INTO idea_vote (idea_id, account_id, created_at)
           VALUES (?, ?, ?) ON CONFLICT(idea_id, account_id) DO NOTHING`,
        )
        .bind(vote.ideaId, vote.accountId, vote.createdAt),
    );
  }
  for (const ideaId of ideaIdByLegacyId.values()) {
    statements.push(
      db
        .prepare(
          `UPDATE idea SET upvote_count = (
             SELECT COUNT(*) FROM idea_vote WHERE idea_id = ?
           ) WHERE id = ?`,
        )
        .bind(ideaId, ideaId),
    );
  }
  statements.push(
    db
      .prepare(
        `INSERT INTO admin_audit_log (
           id, actor_account_id, action, target_type, target_id, metadata_json, occurred_at
         ) VALUES (?, ?, 'ideas.import', 'idea_migration_batch', ?, ?, ?)`,
      )
      .bind(createAuditId(), actorId, input.sourceKey, JSON.stringify(report), timestamp),
  );
  await db.batch(statements);
  return Response.json(report);
}

async function findIdea(
  db: D1Database,
  ideaId: string,
  accountId: string,
): Promise<IdeaRow | null> {
  return db
    .prepare(
      `SELECT idea.id, idea.title, idea.description, idea.author_account_id,
              author.status AS author_status, profile.display_name AS author_name,
              idea.is_public, idea.created_at, idea.updated_at, idea.upvote_count,
              CASE WHEN own_vote.account_id IS NULL THEN 0 ELSE 1 END AS has_voted
       FROM idea
       LEFT JOIN account AS author ON author.id = idea.author_account_id
       LEFT JOIN alumni_profile AS profile ON profile.account_id = author.id
       LEFT JOIN idea_vote AS own_vote
         ON own_vote.idea_id = idea.id AND own_vote.account_id = ?
       WHERE idea.id = ?`,
    )
    .bind(accountId, ideaId)
    .first<IdeaRow>();
}

function presentIdea(row: IdeaRow, accountId: string) {
  const formerMember = row.author_account_id === null || row.author_status === "deleted";
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    author: {
      label: formerMember ? "Ancien membre" : (row.author_name ?? "Membre NIL"),
      isCurrentAccount: !formerMember && row.author_account_id === accountId,
    },
    isPublic: row.is_public === 1,
    canEdit: row.author_account_id === accountId,
    upvoteCount: row.upvote_count,
    hasVoted: row.has_voted === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function parseIdeaMutation(
  value: unknown,
  creating: boolean,
  existing?: IdeaRow,
): { title: string; description: string | null; isPublic: boolean } | Response {
  if (!isObject(value)) return invalid("body");
  const title = value.title === undefined ? existing?.title : value.title;
  const description = value.description === undefined ? existing?.description : value.description;
  const isPublic =
    value.isPublic === undefined ? (existing ? existing.is_public === 1 : true) : value.isPublic;
  if (
    typeof title !== "string" ||
    title.trim().length < 3 ||
    title.trim().length > 120 ||
    (description !== null && typeof description !== "string") ||
    (typeof description === "string" && description.length > 2_000) ||
    typeof isPublic !== "boolean" ||
    (!creating &&
      value.title === undefined &&
      value.description === undefined &&
      value.isPublic === undefined)
  ) {
    return invalid("idea");
  }
  return {
    title: title.trim(),
    description: typeof description === "string" && description.trim() ? description.trim() : null,
    isPublic,
  };
}

function parseMigration(
  value: unknown,
): { sourceKey: string; ideas: LegacyIdeaInput[]; votes: LegacyVoteInput[] } | Response {
  if (
    !isObject(value) ||
    typeof value.sourceKey !== "string" ||
    !value.sourceKey.trim() ||
    !Array.isArray(value.ideas) ||
    !Array.isArray(value.votes)
  ) {
    return invalid("migration");
  }
  const ideas: LegacyIdeaInput[] = [];
  const legacyIds = new Set<string>();
  for (const item of value.ideas) {
    if (
      !isObject(item) ||
      typeof item.legacyId !== "string" ||
      !item.legacyId ||
      legacyIds.has(item.legacyId) ||
      typeof item.title !== "string" ||
      item.title.trim().length < 3 ||
      item.title.trim().length > 120 ||
      (item.description !== undefined &&
        item.description !== null &&
        typeof item.description !== "string") ||
      (item.authorEmail !== undefined &&
        item.authorEmail !== null &&
        typeof item.authorEmail !== "string") ||
      typeof item.createdAt !== "string" ||
      Number.isNaN(Date.parse(item.createdAt)) ||
      (item.isPublic !== undefined && typeof item.isPublic !== "boolean")
    ) {
      return invalid("ideas");
    }
    legacyIds.add(item.legacyId);
    ideas.push({
      legacyId: item.legacyId,
      title: item.title.trim(),
      description:
        typeof item.description === "string" && item.description.trim()
          ? item.description.trim()
          : null,
      authorEmail: typeof item.authorEmail === "string" ? item.authorEmail : null,
      createdAt: new Date(item.createdAt).toISOString(),
      isPublic: item.isPublic !== false,
    });
  }
  const votes: LegacyVoteInput[] = [];
  for (const item of value.votes) {
    if (
      !isObject(item) ||
      typeof item.legacyIdeaId !== "string" ||
      !legacyIds.has(item.legacyIdeaId) ||
      typeof item.voterEmail !== "string" ||
      !item.voterEmail.trim() ||
      (item.createdAt !== undefined &&
        (typeof item.createdAt !== "string" || Number.isNaN(Date.parse(item.createdAt))))
    ) {
      return invalid("votes");
    }
    votes.push({
      legacyIdeaId: item.legacyIdeaId,
      voterEmail: item.voterEmail,
      createdAt:
        typeof item.createdAt === "string"
          ? new Date(item.createdAt).toISOString()
          : new Date("1970-01-01T00:00:00.000Z").toISOString(),
    });
  }
  return { sourceKey: value.sourceKey.trim(), ideas, votes };
}

async function hasValidCsrf(
  request: Request,
  cookies: Map<string, string>,
  expectedHash: string | null,
  pepper: string,
) {
  const csrfToken = cookies.get("__Host-alumni_csrf");
  return Boolean(
    request.headers.get("origin") === new URL(request.url).origin &&
    csrfToken &&
    csrfToken === request.headers.get("x-csrf-token") &&
    expectedHash &&
    (await hashOpaqueToken(csrfToken, pepper)) === expectedHash,
  );
}

function pathMatch(pathname: string, pattern: RegExp) {
  const value = pathname.match(pattern)?.[1];
  return value ? decodeURIComponent(value) : null;
}

function normalizeEmail(value: string) {
  return value.trim().toLocaleLowerCase("en-US");
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseCookies(header: string | null): Map<string, string> {
  const cookies = new Map<string, string>();
  for (const part of header?.split(";") ?? []) {
    const separator = part.indexOf("=");
    if (separator >= 0)
      cookies.set(part.slice(0, separator).trim(), part.slice(separator + 1).trim());
  }
  return cookies;
}

function unauthorized() {
  return Response.json({ error: { code: "unauthorized" } }, { status: 401 });
}

function forbidden(code: string) {
  return Response.json({ error: { code } }, { status: 403 });
}

function notFound() {
  return Response.json({ error: { code: "not_found" } }, { status: 404 });
}

function invalid(field: string) {
  return Response.json({ error: { code: "invalid_idea", field } }, { status: 422 });
}
