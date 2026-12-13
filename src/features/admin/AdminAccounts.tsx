"use client";

import { useEffect, useMemo, useState } from "react";
import type { FormEvent } from "react";

import { useAdminFetch } from "@/features/admin/AdminSession";

import styles from "./AdminAccounts.module.css";

type AccountStatus = "eligible" | "active" | "suspended" | "deletion_pending";

interface AdminAccount {
  id: string;
  email: string | null;
  role: "alumni" | "admin";
  status: AccountStatus;
  activatedAt?: string | null;
  suspendedAt?: string | null;
  deletionRequestedAt?: string | null;
  createdAt?: string;
  updatedAt?: string;
}

interface ImportReport {
  received: number;
  unique: number;
  created: number;
  unchanged: number;
  invalid: number;
  duplicates: number;
}

const statusLabels: Record<AccountStatus, string> = {
  eligible: "Éligible",
  active: "Actif",
  suspended: "Suspendu",
  deletion_pending: "Suppression en cours",
};

export default function AdminAccounts() {
  const adminFetch = useAdminFetch();
  const [accounts, setAccounts] = useState<AdminAccount[]>([]);
  const [whitelist, setWhitelist] = useState("");
  const [report, setReport] = useState<ImportReport | null>(null);
  const [emailChange, setEmailChange] = useState<{ accountId: string; email: string } | null>(null);
  const [verificationCode, setVerificationCode] = useState("");
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    void adminFetch("/api/admin/accounts")
      .then(async (response) => {
        if (response.status === 428)
          throw new Error("Confirmez votre mot de passe avant d’administrer les accès.");
        if (!response.ok) throw new Error("Cette page est réservée aux administrateurs.");
        return (await response.json()) as { accounts: AdminAccount[] };
      })
      .then((result) => {
        if (active) setAccounts(result.accounts);
      })
      .catch((caught: unknown) => {
        if (active) setError(messageFrom(caught));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const counts = useMemo(
    () =>
      accounts.reduce<Record<AccountStatus, number>>(
        (current, account) => ({ ...current, [account.status]: current[account.status] + 1 }),
        { eligible: 0, active: 0, suspended: 0, deletion_pending: 0 },
      ),
    [accounts],
  );

  async function importWhitelist(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setBusyId("import");
    try {
      const emails = whitelist
        .split(/[\n,;]+/u)
        .map((email) => email.trim())
        .filter(Boolean);
      const response = await adminFetch("/api/admin/accounts/import", "POST", { emails });
      const result = (await response.json()) as ImportReport & { error?: { message?: string } };
      if (!response.ok) throw new Error(result.error?.message ?? "L’import a échoué.");
      setReport(result);
      setWhitelist("");
      await reloadAccounts();
    } catch (caught: unknown) {
      setError(messageFrom(caught));
    } finally {
      setBusyId(null);
    }
  }

  async function changeStatus(account: AdminAccount) {
    const status = account.status === "suspended" ? "active" : "suspended";
    setBusyId(account.id);
    setError("");
    try {
      const response = await adminFetch(
        `/api/admin/accounts/${encodeURIComponent(account.id)}`,
        "PATCH",
        {
          status,
        },
      );
      const result = (await response.json()) as {
        account?: AdminAccount;
        error?: { message?: string };
      };
      if (!response.ok || !result.account) {
        throw new Error(result.error?.message ?? "L’état du compte n’a pas pu être modifié.");
      }
      replaceAccount(result.account);
    } catch (caught: unknown) {
      setError(messageFrom(caught));
    } finally {
      setBusyId(null);
    }
  }

  async function requestEmailChange(account: AdminAccount, email: string) {
    setBusyId(account.id);
    setError("");
    try {
      const response = await adminFetch(
        `/api/admin/accounts/${encodeURIComponent(account.id)}/email-change`,
        "POST",
        { email },
      );
      if (!response.ok) throw new Error("La vérification de cette adresse n’a pas pu démarrer.");
      setEmailChange({ accountId: account.id, email });
      setVerificationCode("");
    } catch (caught: unknown) {
      setError(messageFrom(caught));
    } finally {
      setBusyId(null);
    }
  }

  async function completeEmailChange() {
    if (!emailChange) return;
    setBusyId(emailChange.accountId);
    setError("");
    try {
      const response = await adminFetch(
        `/api/admin/accounts/${encodeURIComponent(emailChange.accountId)}/email-change`,
        "PUT",
        { email: emailChange.email, code: verificationCode },
      );
      const result = (await response.json()) as { account?: AdminAccount };
      if (!response.ok || !result.account) throw new Error("Le code de vérification est invalide.");
      replaceAccount(result.account);
      setEmailChange(null);
      setVerificationCode("");
    } catch (caught: unknown) {
      setError(messageFrom(caught));
    } finally {
      setBusyId(null);
    }
  }

  async function reloadAccounts() {
    const response = await adminFetch("/api/admin/accounts");
    if (!response.ok) return;
    const result = (await response.json()) as { accounts: AdminAccount[] };
    setAccounts(result.accounts);
  }

  function replaceAccount(account: AdminAccount) {
    setAccounts((current) =>
      current.map((candidate) =>
        candidate.id === account.id ? { ...candidate, ...account } : candidate,
      ),
    );
  }

  if (loading) return <p className={styles.state}>Chargement des accès…</p>;

  return (
    <div className={styles.console}>
      <section className={styles.metrics} aria-label="Synthèse des accès">
        {(Object.keys(statusLabels) as AccountStatus[]).map((status) => (
          <article key={status}>
            <strong>{counts[status]}</strong>
            <p>{statusLabels[status]}</p>
          </article>
        ))}
      </section>

      <div className={styles.workspace}>
        <form className={styles.importPanel} onSubmit={importWhitelist}>
          <h2>Autoriser des adresses e-mail</h2>
          <p>
            Une adresse par ligne. Les doublons et variantes de casse sont absorbés sans recréer de
            compte.
          </p>
          <label>
            Adresses email
            <textarea
              value={whitelist}
              onChange={(event) => setWhitelist(event.target.value)}
              placeholder={"alumni@exemple.org\nautre@exemple.org"}
              rows={7}
            />
          </label>
          <button type="submit" disabled={busyId === "import" || !whitelist.trim()}>
            {busyId === "import" ? "Import en cours…" : "Vérifier et importer"}
          </button>
          {report && (
            <div className={styles.report} aria-live="polite">
              <strong>{report.created} nouveau(x)</strong>
              <span>{report.unchanged} inchangé(s)</span>
              <span>{report.invalid} anomalie(s)</span>
            </div>
          )}
        </form>

        <section className={styles.ledger}>
          <header>
            <div>
              <h2>Accès au site</h2>
            </div>
            <p>
              {accounts.length} {accounts.length > 1 ? "comptes" : "compte"}
            </p>
          </header>
          {error && <p className={styles.error}>{error}</p>}
          <div className={styles.accountList}>
            {accounts.map((account) => (
              <AccountRow
                key={account.id}
                account={account}
                busy={busyId === account.id}
                onStatus={() => void changeStatus(account)}
                onEmail={(email) => void requestEmailChange(account, email)}
              />
            ))}
          </div>
        </section>
      </div>

      {emailChange && (
        <section className={styles.verifyPanel} aria-live="polite">
          <div>
            <span className={styles.eyebrow}>Vérification requise</span>
            <h2>Code envoyé à {emailChange.email}</h2>
          </div>
          <label>
            Code à six chiffres
            <input
              inputMode="numeric"
              maxLength={6}
              value={verificationCode}
              onChange={(event) => setVerificationCode(event.target.value.replace(/\D/gu, ""))}
            />
          </label>
          <button
            type="button"
            disabled={verificationCode.length !== 6}
            onClick={() => void completeEmailChange()}
          >
            Confirmer la nouvelle adresse
          </button>
        </section>
      )}
    </div>
  );
}

function AccountRow({
  account,
  busy,
  onStatus,
  onEmail,
}: {
  account: AdminAccount;
  busy: boolean;
  onStatus: () => void;
  onEmail: (email: string) => void;
}) {
  const [editingEmail, setEditingEmail] = useState(false);
  const [email, setEmail] = useState(account.email ?? "");
  const canChangeStatus = account.status === "active" || account.status === "suspended";
  return (
    <article className={styles.accountRow}>
      <div className={styles.identity}>
        <span className={`${styles.statusDot} ${styles[account.status]}`} aria-hidden="true" />
        <div>
          <strong>{account.email ?? "Adresse supprimée"}</strong>
          <span>
            {account.role === "admin" ? "Administrateur" : "Alumni"} · {account.id}
          </span>
        </div>
      </div>
      <span className={`${styles.statusBadge} ${styles[account.status]}`}>
        {statusLabels[account.status]}
      </span>
      <div className={styles.rowActions}>
        {canChangeStatus && (
          <button
            type="button"
            disabled={busy}
            onClick={onStatus}
            aria-label={`${account.status === "suspended" ? "Réactiver" : "Suspendre"} ${account.email}`}
          >
            {account.status === "suspended" ? "Réactiver" : "Suspendre"}
          </button>
        )}
        {account.status !== "deletion_pending" && account.email && (
          <button type="button" onClick={() => setEditingEmail((current) => !current)}>
            Changer l’adresse
          </button>
        )}
      </div>
      {editingEmail && (
        <form
          className={styles.emailForm}
          onSubmit={(event) => {
            event.preventDefault();
            onEmail(email);
          }}
        >
          <label>
            Nouvelle adresse
            <input
              type="email"
              required
              value={email}
              onChange={(event) => setEmail(event.target.value)}
            />
          </label>
          <button type="submit" disabled={busy || email === account.email}>
            Envoyer le code
          </button>
        </form>
      )}
    </article>
  );
}

function messageFrom(value: unknown): string {
  return value instanceof Error ? value.message : "Une erreur est survenue.";
}
