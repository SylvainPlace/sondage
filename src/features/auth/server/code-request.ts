import type { D1Database } from "@cloudflare/workers-types";
import { normalizeEmail } from "@/features/accounts/server/account";
import { dailyCapacitySql, utcDayStart } from "@/features/emails/server/daily-capacity";
import { hashOpaqueToken } from "@/lib/security/opaque-token";
import type { EmailProvider } from "@/lib/services/external-services";

export interface CodeRequestDependencies {
  db: D1Database;
  email: EmailProvider;
  pepper: string;
  now?: () => Date;
  createChallengeId?: () => string;
  createCode?: () => string;
}

const hour = 3_600_000;

async function allowIp(db: D1Database, key: string, now: Date) {
  // Multiple requests can share the same millisecond.
  const result = await db
    .prepare(`INSERT INTO auth_rate_limit(limiter_key,window_started_at,request_count)
 SELECT ?,?,1 WHERE (SELECT COALESCE(SUM(request_count),0) FROM auth_rate_limit
 WHERE limiter_key=? AND window_started_at>?)<20
 ON CONFLICT(limiter_key,window_started_at) DO UPDATE SET request_count=request_count+1`)
    .bind(key, now.toISOString(), key, new Date(now.getTime() - hour).toISOString())
    .run();
  return result.meta.changes === 1;
}

export function createCodeRequestHandler(
  deps: CodeRequestDependencies,
  purpose: "activation" | "password_reset",
) {
  const activation = purpose === "activation";
  const neutral = () =>
    Response.json(
      {
        ok: true,
        message: activation
          ? "Si votre adresse est autorisée, consultez vos e-mails. Vous pouvez recevoir jusqu’à 5 codes par heure."
          : "Si votre compte est actif, consultez vos e-mails. Vous pouvez recevoir jusqu’à 5 codes par heure.",
      },
      { status: 202 },
    );
  return async (request: Request) => {
    const now = deps.now?.() ?? new Date();
    const key = await hashOpaqueToken(
      "code-ip:" + (request.headers.get("cf-connecting-ip") ?? "unknown"),
      deps.pepper,
    );
    if (!(await allowIp(deps.db, key, now)))
      return Response.json(
        {
          error: {
            code: "rate_limited",
            message: "Trop de demandes depuis ce réseau. Réessayez plus tard.",
          },
        },
        { status: 429, headers: { "Cache-Control": "no-store" } },
      );
    const body = (await request.json().catch(() => null)) as { email?: unknown } | null;
    if (typeof body?.email !== "string")
      return Response.json(
        { error: { code: "invalid_request", message: "Requête invalide" } },
        { status: 400 },
      );
    const email = normalizeEmail(body.email);
    const challengeId = deps.createChallengeId?.() ?? "challenge_" + crypto.randomUUID();
    const code = deps.createCode?.() ?? createSixDigitCode();
    const day = utcDayStart(now);
    // Check eligibility, rolling windows and daily capacity atomically before delivery.
    const reservation = await deps.db
      .prepare(`INSERT INTO verification_challenge
 (id,account_id,target_email_normalized,purpose,code_hash,requested_at,expires_at)
 SELECT ?,id,email_normalized,?,?,?,? FROM account
 WHERE email_normalized=? AND status=? AND (status='eligible' OR firebase_uid IS NOT NULL)
 AND NOT EXISTS (SELECT 1 FROM verification_challenge WHERE target_email_normalized=? AND requested_at>?)
 AND (SELECT COUNT(*) FROM verification_challenge WHERE target_email_normalized=? AND requested_at>?)<5
 AND ${dailyCapacitySql}`)
      .bind(
        challengeId,
        purpose,
        await hashOpaqueToken(code, deps.pepper),
        now.toISOString(),
        new Date(now.getTime() + 600_000).toISOString(),
        email,
        activation ? "eligible" : "active",
        email,
        new Date(now.getTime() - 60_000).toISOString(),
        email,
        new Date(now.getTime() - hour).toISOString(),
        day,
        day,
      )
      .run();
    if (!reservation.meta.changes) return neutral();
    try {
      await deps.email.send({
        to: email,
        template: activation ? "activation-code" : "password-reset-code",
        variables: { code, expiresInMinutes: "10" },
        idempotencyKey: (activation ? "activation:" : "password-reset:") + challengeId,
      });
    } catch {
      await deps.db
        .prepare(
          "UPDATE verification_challenge SET invalidated_at=? WHERE id=? AND consumed_at IS NULL",
        )
        .bind(now.toISOString(), challengeId)
        .run();
    }
    return neutral();
  };
}
function createSixDigitCode(): string {
  const values = new Uint32Array(1);
  crypto.getRandomValues(values);
  return String((values[0] ?? 0) % 1_000_000).padStart(6, "0");
}
