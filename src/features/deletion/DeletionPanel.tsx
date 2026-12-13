"use client";

import { useEffect, useRef, useState } from "react";

import styles from "./DeletionPanel.module.css";

interface RequestState {
  id: string;
  status: string;
  requestedAt: string;
  dueAt: string;
}

export default function DeletionPanel() {
  const [expanded, setExpanded] = useState(false);
  const panel = useRef<HTMLElement>(null);
  const [request, setRequest] = useState<RequestState | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  useEffect(() => {
    if (expanded) panel.current?.scrollIntoView?.({ block: "nearest" });
  }, [expanded]);

  useEffect(() => {
    void fetch("/api/deletion-request")
      .then((response) => (response.ok ? response.json() : Promise.reject()))
      .then((body: { request: RequestState | null }) => setRequest(body.request))
      .catch(() => setMessage("Réauthentifiez-vous avant de gérer la suppression."));
  }, []);

  async function mutate(method: "POST" | "DELETE") {
    setBusy(true);
    setMessage("");
    const response = await fetch("/api/deletion-request", {
      method,
      headers: { "x-csrf-token": readCookie("__Host-alumni_csrf") },
    });
    if (response.status === 428) {
      setMessage("Confirmez d’abord votre mot de passe dans la section sécurité.");
    } else if (response.ok) {
      const body = (await response.json()) as { request: RequestState };
      setRequest(body.request.status === "cancelled" ? null : body.request);
      setConfirmed(false);
    } else {
      setMessage("La demande n’a pas pu être enregistrée.");
    }
    setBusy(false);
  }

  return (
    <>
      {!request && (
        <button
          type="button"
          className={styles.toggle}
          aria-expanded={expanded}
          aria-controls="deletion-panel"
          disabled={busy}
          onClick={() => {
            setConfirmed(false);
            setExpanded(!expanded);
          }}
        >
          {expanded ? "Masquer les options de suppression" : "Supprimer mes données"}
        </button>
      )}
      <section
        ref={panel}
        id="deletion-panel"
        hidden={!expanded && !request}
        className={styles.panel}
        aria-labelledby="deletion-title"
      >
        <div className={styles.number} aria-hidden="true">
          30
          <small>jours max.</small>
        </div>
        <div className={styles.content}>
          <h2 id="deletion-title">Supprimer mon compte et mes données</h2>
          {request ? (
            <>
              <p>
                Votre demande est enregistrée. Son échéance maximale est le{" "}
                <strong>{new Date(request.dueAt).toLocaleDateString("fr-FR")}</strong>. Vous pouvez
                encore l’annuler tant que le traitement n’a pas commencé.
              </p>
              <button
                disabled={busy || request.status !== "pending"}
                onClick={() => void mutate("DELETE")}
              >
                Annuler ma demande
              </button>
            </>
          ) : (
            <>
              <p>
                Le compte, les sessions et les données identifiantes seront effacés. Seules des
                contributions professionnelles suffisamment généralisées pourront subsister,
                définitivement dissociées de votre identité.
              </p>
              <label>
                <input
                  type="checkbox"
                  checked={confirmed}
                  onChange={(event) => setConfirmed(event.target.checked)}
                />
                <span>Je comprends que le traitement devient irréversible une fois commencé.</span>
              </label>
              <button disabled={busy || !confirmed} onClick={() => void mutate("POST")}>
                Demander la suppression
              </button>
            </>
          )}
          {message && <p className={styles.message}>{message}</p>}
        </div>
      </section>
    </>
  );
}

function readCookie(name: string) {
  const prefix = `${name}=`;
  return (
    document.cookie
      .split(";")
      .map((part) => part.trim())
      .find((part) => part.startsWith(prefix))
      ?.slice(prefix.length) ?? ""
  );
}
