import type { D1Database } from "@cloudflare/workers-types";

import { normalize, oneEdit } from "../suggestions";

interface Vote {
  voter: string;
  label: string;
  category: string;
  detail: string;
}

export async function communitySuggestion(
  db: D1Database,
  accountId: string,
  kind: "job" | "employer",
  value: string,
) {
  const input = normalize(value);
  if (input.length < 3 || input.length > 180) return null;
  const job = kind === "job";
  const rows = await db
    .prepare(`
    SELECT DISTINCT a.account_id AS voter, ${job ? "s.job_title" : "a.employer_name"} AS label,
           c.id AS category, ${job ? "d.id" : "s.organization_nature"} AS detail
    FROM professional_activity a
    JOIN account u ON u.id=a.account_id AND u.status='active'
    JOIN situation_snapshot s ON s.activity_id=a.id AND s.source='alumni'
    JOIN taxonomy_category c ON c.id=${job ? "a.occupation_category_id" : "s.sector_category_id"} AND c.active=1
    ${job ? "JOIN taxonomy_category d ON d.id=c.parent_id AND d.active=1" : " "}
    WHERE a.account_id<>? AND a.account_id NOT GLOB 'demo_*'
      AND c.id NOT GLOB '*_other'
      ${job ? "" : "AND a.employer_name IS NOT NULL AND s.organization_nature IS NOT NULL"}
  `)
    .bind(accountId)
    .all<Vote>();

  // A typo can select an established label, never pool votes from similar labels.
  const groups = new Map<string, Vote[]>();
  for (const row of rows.results) {
    const key = normalize(row.label);
    if (input !== key && !oneEdit(input, key)) continue;
    const votes = groups.get(key) ?? [];
    votes.push(row);
    groups.set(key, votes);
  }
  const candidates = groups.has(input) ? [groups.get(input)!] : Array.from(groups.values());
  const accepted = candidates.filter(
    (votes) =>
      new Set(votes.map((v) => v.voter)).size >= 3 &&
      votes.every((v) => v.category === votes[0]?.category && v.detail === votes[0]?.detail),
  );
  if (accepted.length !== 1) return null;
  const vote = accepted[0]?.[0];
  if (!vote) return null;
  return job
    ? { domainCategoryId: vote.detail, occupationCategoryId: vote.category }
    : { sectorCategoryId: vote.category, organizationNature: vote.detail };
}
