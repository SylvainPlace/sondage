"use client";

import { useEffect, useState } from "react";

import { useAdminFetch } from "@/features/admin/AdminSession";

import styles from "./AdminDeletions.module.css";

interface DeletionRequest {
  id: string;
  status: string;
  requestedAt: string;
  dueAt: string;
  processedAt?: string;
  anonymizedContributionCount?: number;
  deletedContributionCount?: number;
  note?: string;
}

export default function AdminDeletions() {
  const adminFetch = useAdminFetch();
  const [requests, setRequests] = useState<DeletionRequest[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    void reload();
  }, []);

  async function reload() {
    const response = await adminFetch("/api/admin/deletion-requests");
    if (!response.ok) {
      setError(
        response.status === 428
          ? "Réauthentifiez-vous pour consulter les demandes."
          : "Accès administrateur requis.",
      );
      return;
    }
    const body = (await response.json()) as { requests: DeletionRequest[] };
    setRequests(body.requests);
  }

  async function processRequest(request: DeletionRequest) {
    if (!window.confirm("Démarrer le traitement irréversible de cette demande ?")) return;
    setBusy(request.id);
    const response = await adminFetch(`/api/admin/deletion-requests/${request.id}/process`, "POST");
    if (!response.ok) setError("Le traitement n’a pas pu être achevé.");
    await reload();
    setBusy(null);
  }

  return (
    <section className={styles.ledger}>
      <header>
        <div>
          <h2>Demandes et échéances</h2>
        </div>
        <strong>{requests.filter((item) => item.status === "pending").length} à traiter</strong>
      </header>
      {error && <p className={styles.error}>{error}</p>}
      {requests.length === 0 && !error && <p>Aucune demande de suppression.</p>}
      <div className={styles.list}>
        {requests.map((request) => (
          <article key={request.id}>
            <div>
              <span className={styles.status}>{statusLabel(request.status)}</span>
              <h3>Échéance {new Date(request.dueAt).toLocaleDateString("fr-FR")}</h3>
              <p>
                Reçue le {new Date(request.requestedAt).toLocaleDateString("fr-FR")}
                {request.processedAt
                  ? ` · traitée le ${new Date(request.processedAt).toLocaleDateString("fr-FR")}`
                  : ""}
              </p>
              {request.status === "completed" && (
                <small>
                  {request.anonymizedContributionCount ?? 0} contribution(s) anonymisée(s) ·{" "}
                  {request.deletedContributionCount ?? 0} supprimée(s)
                </small>
              )}
            </div>
            {request.status === "pending" && (
              <button disabled={busy === request.id} onClick={() => void processRequest(request)}>
                Traiter maintenant
              </button>
            )}
          </article>
        ))}
      </div>
    </section>
  );
}

function statusLabel(status: string) {
  return (
    {
      pending: "En attente",
      processing: "En cours",
      completed: "Terminée",
      cancelled: "Annulée",
      failed: "Échec",
    }[status] ?? status
  );
}
