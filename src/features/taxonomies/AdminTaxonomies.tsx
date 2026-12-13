"use client";

import { useEffect, useMemo, useState } from "react";
import type { FormEvent } from "react";

import { useAdminFetch } from "@/features/admin/AdminSession";

import styles from "./AdminTaxonomies.module.css";

type Kind = "domain" | "occupation" | "sector" | "benefit";

interface Category {
  id: string;
  kind: Kind;
  parentId: string | null;
  code: string;
  label: string;
  active: boolean;
  aliases: Array<{ id: string; value: string; matchMode: string }>;
}

interface Proposal {
  id: string;
  kind: Kind;
  rawValue: string;
  status: string;
  mappedCategoryId: string | null;
  submittedAt: string;
}

interface Overview {
  categories: Category[];
  parentCategories: Array<{ id: string; label: string }>;
  proposals: Proposal[];
  reclassifications: Array<{
    id: string;
    previousCategoryId: string;
    newCategoryId: string;
    actorAccountId: string | null;
    reason: string;
    status: string;
    affectedCount: number;
    occurredAt: string;
    reversalReason: string | null;
  }>;
}

interface Preview {
  previousCategory: { id: string; label: string };
  newCategory: { id: string; label: string };
  affectedCount: number;
  examples: Array<{ source: string; value: string }>;
}

const KIND_LABELS: Record<Kind, string> = {
  domain: "Domaines professionnels",
  occupation: "Métiers",
  sector: "Secteurs d’activité",
  benefit: "Avantages",
};

export default function AdminTaxonomies() {
  const adminFetch = useAdminFetch();
  const [kind, setKind] = useState<Kind>("occupation");
  const [overview, setOverview] = useState<Overview | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [previousCategoryId, setPreviousCategoryId] = useState("");
  const [newCategoryId, setNewCategoryId] = useState("");
  const [reclassificationReason, setReclassificationReason] = useState("");
  const [lastOperationId, setLastOperationId] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void load(kind);
  }, [kind]);

  async function load(nextKind: Kind) {
    setError("");
    try {
      const response = await adminFetch(`/api/admin/taxonomies?kind=${nextKind}&status=all`);
      if (!response.ok) {
        throw new Error(
          response.status === 428
            ? "Une réauthentification récente est nécessaire."
            : "Accès administrateur requis.",
        );
      }
      setOverview((await response.json()) as Overview);
      setPreview(null);
      setPreviousCategoryId("");
      setNewCategoryId("");
    } catch (caught) {
      setError(messageFrom(caught));
    }
  }

  const activeCategories = useMemo(
    () => overview?.categories.filter((category) => category.active) ?? [],
    [overview],
  );
  const pending = overview?.proposals.filter((proposal) => proposal.status === "pending") ?? [];

  async function requestPreview(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const response = await adminFetch("/api/admin/taxonomies/reclassifications/preview", "POST", {
        previousCategoryId,
        newCategoryId,
      });
      if (!response.ok)
        throw new Error("Les deux catégories doivent être actives et du même type.");
      const body = (await response.json()) as { preview: Preview };
      setPreview(body.preview);
    } catch (caught) {
      setError(messageFrom(caught));
    } finally {
      setBusy(false);
    }
  }

  async function confirmReclassification() {
    setBusy(true);
    setError("");
    try {
      const response = await adminFetch("/api/admin/taxonomies/reclassifications", "POST", {
        previousCategoryId,
        newCategoryId,
        reason: reclassificationReason,
      });
      if (!response.ok) throw new Error("La reclassification n’a pas pu être confirmée.");
      const body = (await response.json()) as { operation: { id: string; affectedCount: number } };
      setLastOperationId(body.operation.id);
      setMessage(`${body.operation.affectedCount} référence(s) reclassée(s), journal conservé.`);
      setPreview(null);
    } catch (caught) {
      setError(messageFrom(caught));
    } finally {
      setBusy(false);
    }
  }

  async function reverseLastOperation() {
    if (!lastOperationId) return;
    setBusy(true);
    try {
      const response = await adminFetch(
        `/api/admin/taxonomies/reclassifications/${lastOperationId}/reversal`,
        "POST",
        { reason: "Annulation depuis l’administration" },
      );
      if (!response.ok) throw new Error("L’annulation n’a pas pu être appliquée.");
      setMessage("La classification précédente a été restaurée. Le journal est conservé.");
      setLastOperationId(null);
    } catch (caught) {
      setError(messageFrom(caught));
    } finally {
      setBusy(false);
    }
  }

  if (!overview) return <div className={styles.state}>{error || "Ouverture du registre…"}</div>;

  return (
    <div className={styles.workspace}>
      <nav className={styles.kindRail} aria-label="Types de taxonomie">
        {(Object.keys(KIND_LABELS) as Kind[]).map((value) => (
          <button
            key={value}
            type="button"
            className={value === kind ? styles.activeKind : ""}
            onClick={() => setKind(value)}
          >
            <span>{KIND_LABELS[value]}</span>
            <strong>
              {value === kind
                ? overview.proposals.filter((proposal) => proposal.status === "pending").length
                : "·"}
            </strong>
          </button>
        ))}
      </nav>

      <div className={styles.content}>
        {(message || error) && (
          <div className={error ? styles.error : styles.message} role="status">
            {error || message}
          </div>
        )}

        <section className={styles.queue}>
          <header className={styles.sectionHeader}>
            <div>
              <h2>Réponses « Autre » à classer</h2>
            </div>
            <strong>{pending.length} en attente</strong>
          </header>
          {pending.length === 0 ? (
            <p className={styles.empty}>Toutes les réponses sont classées.</p>
          ) : (
            <div className={styles.proposals}>
              {pending.map((proposal, index) => (
                <ProposalCard
                  key={proposal.id}
                  proposal={proposal}
                  categories={activeCategories}
                  parentCategories={overview.parentCategories}
                  index={index}
                  onChanged={() => load(kind)}
                />
              ))}
            </div>
          )}
        </section>

        <section className={styles.registry}>
          <header className={styles.sectionHeader}>
            <div>
              <h2>Noms et synonymes des catégories</h2>
            </div>
            <strong>{overview.categories.length} catégories</strong>
          </header>
          <div className={styles.categoryGrid}>
            {overview.categories.map((category) => (
              <CategoryEditor
                key={category.id}
                category={category}
                domain={
                  overview.parentCategories.find((item) => item.id === category.parentId)?.label
                }
                onChanged={() => load(kind)}
              />
            ))}
          </div>
        </section>

        <section className={styles.reclassification}>
          <header className={styles.sectionHeader}>
            <div>
              <h2>Reclasser des réponses</h2>
            </div>
            <strong>Chaque modification est enregistrée</strong>
          </header>
          <form className={styles.reclassificationForm} onSubmit={requestPreview}>
            <label>
              Catégorie actuelle
              <select
                required
                value={previousCategoryId}
                onChange={(event) => {
                  setPreviousCategoryId(event.target.value);
                  setPreview(null);
                }}
              >
                <option value="">Choisir…</option>
                {overview.categories.map((category) => (
                  <option key={category.id} value={category.id}>
                    {category.label}
                  </option>
                ))}
              </select>
            </label>
            <div className={styles.arrow} aria-hidden="true">
              →
            </div>
            <label>
              Nouvelle catégorie
              <select
                required
                value={newCategoryId}
                onChange={(event) => {
                  setNewCategoryId(event.target.value);
                  setPreview(null);
                }}
              >
                <option value="">Choisir…</option>
                {activeCategories.map((category) => (
                  <option key={category.id} value={category.id}>
                    {category.label}
                  </option>
                ))}
              </select>
            </label>
            <button disabled={busy}>Prévisualiser</button>
          </form>
          {preview && (
            <div className={styles.preview}>
              <div className={styles.previewCount}>
                <strong>{preview.affectedCount}</strong>
                <span>référence(s) concernée(s)</span>
              </div>
              <div>
                <p>Exemples non sensibles</p>
                <ul>
                  {preview.examples.map((example) => (
                    <li key={`${example.source}-${example.value}`}>{example.value}</li>
                  ))}
                </ul>
              </div>
              <label>
                Raison obligatoire
                <input
                  required
                  value={reclassificationReason}
                  onChange={(event) => setReclassificationReason(event.target.value)}
                  placeholder="Ex. fusion de deux libellés équivalents"
                />
              </label>
              <button
                type="button"
                disabled={busy || !reclassificationReason.trim()}
                onClick={() => void confirmReclassification()}
              >
                Confirmer la reclassification
              </button>
            </div>
          )}
          {lastOperationId && (
            <button
              className={styles.undo}
              disabled={busy}
              onClick={() => void reverseLastOperation()}
            >
              Annuler la dernière opération
            </button>
          )}
          {overview.reclassifications.length > 0 && (
            <div className={styles.history}>
              <h3>Journal récent</h3>
              {overview.reclassifications.map((operation) => (
                <article key={operation.id}>
                  <span>{operation.status === "reversed" ? "Annulée" : "Appliquée"}</span>
                  <strong>
                    {labelFor(overview.categories, operation.previousCategoryId)} →{" "}
                    {labelFor(overview.categories, operation.newCategoryId)}
                  </strong>
                  <small>
                    {operation.affectedCount} référence(s) · {operation.reason} ·{" "}
                    {new Date(operation.occurredAt).toLocaleString("fr-FR")}
                  </small>
                </article>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}

function ProposalCard({
  proposal,
  categories,
  parentCategories,
  index,
  onChanged,
}: {
  proposal: Proposal;
  categories: Category[];
  parentCategories: Array<{ id: string; label: string }>;
  index: number;
  onChanged: () => Promise<void>;
}) {
  const adminFetch = useAdminFetch();
  const [categoryId, setCategoryId] = useState(categories[0]?.id ?? "");
  const [reason, setReason] = useState("");
  const [newLabel, setNewLabel] = useState("");
  const [parentId, setParentId] = useState(parentCategories[0]?.id ?? "");
  const [busy, setBusy] = useState(false);

  async function decide(action: "map" | "create" | "non_statistical" | "dismiss") {
    setBusy(true);
    const body = {
      action,
      reason: reason || "Décision éditoriale",
      ...(action === "map" ? { categoryId } : {}),
      ...(action === "create"
        ? {
            category: {
              label: newLabel,
              code: slugify(newLabel),
              ...(proposal.kind === "occupation" ? { parentId } : {}),
            },
          }
        : {}),
    };
    const response = await adminFetch(
      `/api/admin/taxonomies/proposals/${proposal.id}/decision`,
      "POST",
      body,
    );
    setBusy(false);
    if (response.ok) await onChanged();
  }

  return (
    <article className={styles.proposalCard} style={{ "--index": index } as React.CSSProperties}>
      <div className={styles.proposalIndex}>{String(index + 1).padStart(2, "0")}</div>
      <div className={styles.proposalBody}>
        <span>Valeur brute conservée</span>
        <h3>« {proposal.rawValue} »</h3>
        <input
          aria-label="Raison de la décision"
          value={reason}
          onChange={(event) => setReason(event.target.value)}
          placeholder="Note de décision"
        />
        <div className={styles.mappingRow}>
          <select value={categoryId} onChange={(event) => setCategoryId(event.target.value)}>
            {categories.map((category) => (
              <option key={category.id} value={category.id}>
                {category.label}
              </option>
            ))}
          </select>
          <button disabled={busy || !categoryId} onClick={() => void decide("map")}>
            Rattacher
          </button>
        </div>
        <div className={styles.mappingRow}>
          <input
            value={newLabel}
            onChange={(event) => setNewLabel(event.target.value)}
            placeholder="Nouvelle catégorie"
          />
          <button
            disabled={busy || !newLabel.trim() || (proposal.kind === "occupation" && !parentId)}
            onClick={() => void decide("create")}
          >
            Créer
          </button>
        </div>
        {proposal.kind === "occupation" && (
          <select
            aria-label="Domaine professionnel du nouveau métier"
            value={parentId}
            onChange={(event) => setParentId(event.target.value)}
          >
            {parentCategories.map((parent) => (
              <option key={parent.id} value={parent.id}>
                Domaine · {parent.label}
              </option>
            ))}
          </select>
        )}
        <div className={styles.quietActions}>
          <button disabled={busy} onClick={() => void decide("non_statistical")}>
            Garder hors statistiques
          </button>
          <button disabled={busy} onClick={() => void decide("dismiss")}>
            Rejeter
          </button>
        </div>
      </div>
    </article>
  );
}

function CategoryEditor({
  category,
  domain,
  onChanged,
}: {
  category: Category;
  domain?: string;
  onChanged: () => Promise<void>;
}) {
  const adminFetch = useAdminFetch();
  const [label, setLabel] = useState(category.label);
  const [alias, setAlias] = useState("");
  const [busy, setBusy] = useState(false);

  async function save(active = category.active) {
    setBusy(true);
    const response = await adminFetch(`/api/admin/taxonomies/categories/${category.id}`, "PATCH", {
      label,
      active,
      reason: active === category.active ? "Mise à jour éditoriale" : "Changement d’archivage",
      ...(alias ? { aliases: [{ value: alias, matchMode: "exact" }] } : {}),
    });
    setBusy(false);
    if (response.ok) await onChanged();
  }

  return (
    <details className={`${styles.categoryCard} ${category.active ? "" : styles.archived}`}>
      <summary>
        {category.label}
        {domain && <small> · {domain}</small>}
        {!category.active && " (archivée)"}
      </summary>
      <div className={styles.categoryFields}>
        <div className={styles.categoryMeta}>
          <code>{category.code}</code>
          <span>{category.active ? "Active" : "Archivée"}</span>
        </div>
        <input
          value={label}
          onChange={(event) => setLabel(event.target.value)}
          aria-label="Libellé"
        />
        <div className={styles.aliases}>
          {category.aliases.map((item) => (
            <span key={item.id}>{item.value}</span>
          ))}
        </div>
        <input
          value={alias}
          onChange={(event) => setAlias(event.target.value)}
          placeholder="Ajouter un synonyme"
          aria-label="Nouveau synonyme"
        />
        <div className={styles.cardActions}>
          <button disabled={busy || !label.trim()} onClick={() => void save()}>
            Enregistrer
          </button>
          <button disabled={busy} onClick={() => void save(!category.active)}>
            {category.active ? "Archiver" : "Réactiver"}
          </button>
        </div>
      </div>
    </details>
  );
}

function slugify(value: string) {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "_")
    .replace(/^_|_$/gu, "");
}

function labelFor(categories: Category[], id: string) {
  return categories.find((category) => category.id === id)?.label ?? id;
}

function messageFrom(value: unknown) {
  return value instanceof Error ? value.message : "Une erreur est survenue.";
}
