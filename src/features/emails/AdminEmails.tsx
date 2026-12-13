"use client";

import { useEffect, useState } from "react";
import type { FormEvent } from "react";

import { useAdminFetch } from "@/features/admin/AdminSession";

import styles from "./AdminEmails.module.css";

interface Configuration {
  remindersPaused: boolean;
  invitationsPaused: boolean;
  reminderAfterMonths: number;
  reminderRepeatMonths: number;
  reminderDailyLimit: number;
  invitationDailyLimit: number;
  transactionalDailyReserve: number;
  providerDailyLimit: number;
}
interface Candidate {
  accountId: string;
  email: string;
  status: string;
}
interface Job {
  id: string;
  type: string;
  recipientEmail: string;
  status: string;
  scheduledAt: string;
  attemptCount: number;
  nextAttemptAt: string | null;
  sentAt: string | null;
  lastErrorCode: string | null;
}
interface Overview {
  configuration: Configuration;
  candidates: Candidate[];
  jobs: Job[];
}

const typeLabels: Record<string, string> = {
  invitation: "Invitation",
  invitation_reminder: "Relance",
  profile_reminder: "Rappel de profil",
};
const statusLabels: Record<string, string> = {
  pending: "À venir",
  sending: "Réservé",
  sent: "Envoyé",
  retry: "À réessayer",
  failed: "Échoué",
  cancelled: "Annulé",
};

export default function AdminEmails() {
  const adminFetch = useAdminFetch();
  const [overview, setOverview] = useState<Overview | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [scheduledAt, setScheduledAt] = useState("");
  const [reminderAt, setReminderAt] = useState("");
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void reload();
  }, []);

  async function reload() {
    try {
      const response = await adminFetch("/api/admin/emails");
      if (!response.ok)
        throw new Error(
          response.status === 428
            ? "Réauthentifiez-vous pour administrer les emails."
            : "Accès administrateur requis.",
        );
      setOverview((await response.json()) as Overview);
    } catch (caught) {
      setError(messageFrom(caught));
    }
  }

  async function schedule(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const response = await adminFetch("/api/admin/emails/invitations", "POST", {
        accountIds: selected,
        scheduledAt: new Date(scheduledAt).toISOString(),
        ...(reminderAt ? { reminderAt: new Date(reminderAt).toISOString() } : {}),
      });
      if (!response.ok) throw new Error("La programmation est invalide.");
      const result = (await response.json()) as { scheduled: number };
      setMessage(`${result.scheduled} email(s) programmé(s).`);
      setSelected([]);
      await reload();
    } catch (caught) {
      setError(messageFrom(caught));
    } finally {
      setBusy(false);
    }
  }

  async function saveConfiguration(next: Configuration) {
    setBusy(true);
    setError("");
    try {
      const response = await adminFetch("/api/admin/emails/configuration", "PUT", next);
      if (!response.ok) throw new Error("La configuration n’a pas pu être enregistrée.");
      setOverview((current) => (current ? { ...current, configuration: next } : current));
      setMessage("Configuration enregistrée. Les prochains lots l’utiliseront automatiquement.");
    } catch (caught) {
      setError(messageFrom(caught));
    } finally {
      setBusy(false);
    }
  }

  if (!overview)
    return <div className={styles.state}>{error || "Chargement des automatisations…"}</div>;
  const config = overview.configuration;
  return (
    <div className={styles.stack}>
      {(error || message) && (
        <div className={error ? styles.error : styles.message} role="status">
          {error || message}
        </div>
      )}
      <section className={styles.panel}>
        <header>
          <div>
            <h2>Plafonds d’envoi et fréquence des rappels</h2>
          </div>
          <strong>
            {config.providerDailyLimit - config.transactionalDailyReserve} emails de campagne
            disponibles
          </strong>
        </header>
        <div className={styles.configGrid}>
          <label>
            Invitations par jour
            <input
              type="number"
              min="0"
              value={config.invitationDailyLimit}
              onChange={(event) =>
                setOverview({
                  ...overview,
                  configuration: { ...config, invitationDailyLimit: Number(event.target.value) },
                })
              }
            />
          </label>
          <label>
            Rappels par jour
            <input
              type="number"
              min="0"
              value={config.reminderDailyLimit}
              onChange={(event) =>
                setOverview({
                  ...overview,
                  configuration: { ...config, reminderDailyLimit: Number(event.target.value) },
                })
              }
            />
          </label>
          <label>
            Réserve transactionnelle
            <input
              type="number"
              min="0"
              value={config.transactionalDailyReserve}
              onChange={(event) =>
                setOverview({
                  ...overview,
                  configuration: {
                    ...config,
                    transactionalDailyReserve: Number(event.target.value),
                  },
                })
              }
            />
          </label>
          <label>
            Quota fournisseur
            <input
              type="number"
              min="1"
              value={config.providerDailyLimit}
              onChange={(event) =>
                setOverview({
                  ...overview,
                  configuration: { ...config, providerDailyLimit: Number(event.target.value) },
                })
              }
            />
          </label>
          <label>
            Premier rappel après
            <input
              type="number"
              min="1"
              value={config.reminderAfterMonths}
              onChange={(event) =>
                setOverview({
                  ...overview,
                  configuration: { ...config, reminderAfterMonths: Number(event.target.value) },
                })
              }
            />
            <small>mois</small>
          </label>
          <label>
            Répéter tous les
            <input
              type="number"
              min="1"
              value={config.reminderRepeatMonths}
              onChange={(event) =>
                setOverview({
                  ...overview,
                  configuration: { ...config, reminderRepeatMonths: Number(event.target.value) },
                })
              }
            />
            <small>mois</small>
          </label>
        </div>
        <div className={styles.actions}>
          <button
            type="button"
            className={config.invitationsPaused ? styles.paused : ""}
            onClick={() =>
              void saveConfiguration({ ...config, invitationsPaused: !config.invitationsPaused })
            }
          >
            {config.invitationsPaused
              ? "Reprendre les invitations"
              : "Mettre les invitations en pause"}
          </button>
          <button
            type="button"
            className={config.remindersPaused ? styles.paused : ""}
            onClick={() =>
              void saveConfiguration({ ...config, remindersPaused: !config.remindersPaused })
            }
          >
            {config.remindersPaused ? "Reprendre les rappels" : "Mettre les rappels en pause"}
          </button>
          <button type="button" disabled={busy} onClick={() => void saveConfiguration(config)}>
            Enregistrer les plafonds
          </button>
        </div>
      </section>
      <section className={styles.panel}>
        <header>
          <div>
            <h2>Programmer des invitations</h2>
          </div>
          <strong>
            {overview.candidates.length}{" "}
            {overview.candidates.length > 1 ? "comptes éligibles" : "compte éligible"}
          </strong>
        </header>
        <form onSubmit={schedule}>
          <div className={styles.candidates}>
            {overview.candidates.map((candidate) => (
              <label key={candidate.accountId}>
                <input
                  type="checkbox"
                  checked={selected.includes(candidate.accountId)}
                  onChange={(event) =>
                    setSelected((current) =>
                      event.target.checked
                        ? [...current, candidate.accountId]
                        : current.filter((id) => id !== candidate.accountId),
                    )
                  }
                />
                <span>{candidate.email}</span>
              </label>
            ))}
          </div>
          <div className={styles.scheduleFields}>
            <label>
              Envoi initial
              <input
                type="datetime-local"
                required
                value={scheduledAt}
                onChange={(event) => setScheduledAt(event.target.value)}
              />
            </label>
            <label>
              Relance facultative
              <input
                type="datetime-local"
                value={reminderAt}
                onChange={(event) => setReminderAt(event.target.value)}
              />
            </label>
            <button disabled={busy || selected.length === 0}>Programmer</button>
          </div>
        </form>
      </section>
      <section className={styles.panel}>
        <header>
          <div>
            <h2>Journal des envois</h2>
          </div>
          {overview.jobs.length > 0 && (
            <strong>
              {overview.jobs.length} envoi{overview.jobs.length > 1 ? "s" : ""}
            </strong>
          )}
        </header>
        {overview.jobs.length === 0 ? (
          <p>Aucun envoi enregistré.</p>
        ) : (
          <div className={styles.tableWrap}>
            <table>
              <thead>
                <tr>
                  <th>Destinataire</th>
                  <th>Type</th>
                  <th>État</th>
                  <th>Échéance</th>
                  <th>Tentatives</th>
                </tr>
              </thead>
              <tbody>
                {overview.jobs.map((job) => (
                  <tr key={job.id}>
                    <td>{job.recipientEmail}</td>
                    <td>{typeLabels[job.type] ?? job.type}</td>
                    <td>
                      <span className={`${styles.badge} ${styles[job.status]}`}>
                        {statusLabels[job.status] ?? job.status}
                      </span>
                    </td>
                    <td>
                      {new Date(job.nextAttemptAt ?? job.sentAt ?? job.scheduledAt).toLocaleString(
                        "fr-FR",
                      )}
                    </td>
                    <td>
                      {job.attemptCount}
                      {job.lastErrorCode ? ` · ${job.lastErrorCode}` : ""}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

function messageFrom(value: unknown) {
  return value instanceof Error ? value.message : "Une erreur est survenue.";
}
