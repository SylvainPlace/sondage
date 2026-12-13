"use client";

import { useEffect, useState } from "react";
import type { FormEvent } from "react";

import styles from "./IdeasBoard.module.css";

interface Idea {
  id: string;
  title: string;
  description: string | null;
  author: { label: string; isCurrentAccount: boolean };
  isPublic: boolean;
  canEdit: boolean;
  upvoteCount: number;
  hasVoted: boolean;
  createdAt: string;
  updatedAt: string;
}

export default function IdeasBoard() {
  const [ideas, setIdeas] = useState<Idea[]>([]);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [isPublic, setIsPublic] = useState(true);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void reload();
  }, []);

  async function reload() {
    try {
      const response = await fetch("/api/ideas");
      if (!response.ok) throw new Error("Connectez-vous pour accéder à la boîte à idées.");
      const body = (await response.json()) as { ideas: Idea[] };
      setIdeas(body.ideas);
    } catch (caught) {
      setError(messageFrom(caught));
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const url = editingId ? `/api/ideas/${editingId}` : "/api/ideas";
      const response = await authenticatedFetch(url, editingId ? "PATCH" : "POST", {
        title,
        description,
        isPublic,
      });
      if (!response.ok) throw new Error("L’idée n’a pas pu être enregistrée.");
      resetForm();
      await reload();
    } catch (caught) {
      setError(messageFrom(caught));
    } finally {
      setBusy(false);
    }
  }

  async function toggleVote(idea: Idea) {
    setIdeas((current) =>
      current.map((item) =>
        item.id === idea.id
          ? {
              ...item,
              hasVoted: !item.hasVoted,
              upvoteCount: Math.max(0, item.upvoteCount + (item.hasVoted ? -1 : 1)),
            }
          : item,
      ),
    );
    const response = await authenticatedFetch(
      `/api/ideas/${idea.id}/vote`,
      idea.hasVoted ? "DELETE" : "PUT",
    );
    if (!response.ok) await reload();
  }

  async function remove(idea: Idea) {
    if (!window.confirm(`Supprimer « ${idea.title} » ?`)) return;
    const response = await authenticatedFetch(`/api/ideas/${idea.id}`, "DELETE");
    if (response.ok) {
      if (editingId === idea.id) resetForm();
      await reload();
    }
  }

  function edit(idea: Idea) {
    setEditingId(idea.id);
    setTitle(idea.title);
    setDescription(idea.description ?? "");
    setIsPublic(idea.isPublic);
    document.querySelector("main")?.scrollIntoView({ behavior: "smooth" });
  }

  function resetForm() {
    setEditingId(null);
    setTitle("");
    setDescription("");
    setIsPublic(true);
  }

  return (
    <div className={styles.board}>
      <aside className={styles.composer}>
        <div className={styles.composerHeading}>
          <h2>{editingId ? "Modifier mon idée" : "Proposer une idée"}</h2>
        </div>
        <form onSubmit={submit}>
          <label>
            Titre
            <input
              required
              minLength={3}
              maxLength={120}
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              placeholder="Ex. Une permanence mensuelle entre promotions"
            />
          </label>
          <label>
            Pourquoi cette idée ?
            <textarea
              maxLength={2000}
              rows={6}
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              placeholder="Décrivez le besoin et ce que cela changerait."
            />
          </label>
          <label className={styles.visibility}>
            <input
              type="checkbox"
              checked={isPublic}
              onChange={(event) => setIsPublic(event.target.checked)}
            />
            <span>
              <strong>Visible par les alumni</strong>
              <small>Décochez pour conserver un brouillon privé.</small>
            </span>
          </label>
          {error && <p className={styles.error}>{error}</p>}
          <div className={styles.formActions}>
            <button disabled={busy}>{editingId ? "Enregistrer" : "Publier l’idée"}</button>
            {editingId && (
              <button type="button" className={styles.secondary} onClick={resetForm}>
                Annuler
              </button>
            )}
          </div>
        </form>
      </aside>

      <section className={styles.feed} aria-live="polite">
        <header className={styles.feedHeader}>
          <div>
            <h2>Idées publiées</h2>
          </div>
          <strong>{ideas.length}</strong>
        </header>
        {ideas.length === 0 ? (
          <div className={styles.empty}>
            <p>Aucune idée publiée.</p>
          </div>
        ) : (
          <div className={styles.ideas}>
            {ideas.map((idea, index) => (
              <article
                key={idea.id}
                className={`${styles.idea} ${idea.isPublic ? "" : styles.private}`}
                style={{ "--order": index } as React.CSSProperties}
              >
                <button
                  className={`${styles.vote} ${idea.hasVoted ? styles.voted : ""}`}
                  aria-label={idea.hasVoted ? "Retirer mon vote" : "Voter pour cette idée"}
                  aria-pressed={idea.hasVoted}
                  onClick={() => void toggleVote(idea)}
                >
                  <span aria-hidden="true">↑</span>
                  <strong>{idea.upvoteCount}</strong>
                </button>
                <div className={styles.ideaBody}>
                  <div className={styles.ideaMeta}>
                    <span>{idea.author.label}</span>
                    <time dateTime={idea.createdAt}>
                      {new Date(idea.createdAt).toLocaleDateString("fr-FR", {
                        day: "2-digit",
                        month: "short",
                        year: "numeric",
                      })}
                    </time>
                    {!idea.isPublic && <em>Brouillon privé</em>}
                  </div>
                  <h3>{idea.title}</h3>
                  {idea.description && <p>{idea.description}</p>}
                  {idea.canEdit && (
                    <div className={styles.ownerActions}>
                      <button onClick={() => edit(idea)}>Modifier</button>
                      <button onClick={() => void remove(idea)}>Supprimer</button>
                    </div>
                  )}
                </div>
              </article>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

async function authenticatedFetch(
  url: string,
  method: "POST" | "PATCH" | "PUT" | "DELETE",
  body?: object,
) {
  return fetch(url, {
    method,
    headers: {
      "content-type": "application/json",
      "x-csrf-token": readCookie("__Host-alumni_csrf"),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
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

function messageFrom(value: unknown) {
  return value instanceof Error ? value.message : "Une erreur est survenue.";
}
