"use client";

import { useRouter } from "next/navigation";
import { FormEvent, useEffect, useState } from "react";

import styles from "./ProfileEditor.module.css";

interface ProfileValue {
  graduationYear: number | null;
  specialty: string | null;
  additionalDegrees: string[];
  availableForRecruiting: boolean;
  availableForMentoring: boolean;
  remindersEnabled: boolean;
}

interface ProfileResponse {
  profile: ProfileValue;
  directoryConsent: {
    directoryEnabled: boolean;
  };
}

interface ErrorResponse {
  error?: {
    message?: string;
    fields?: Record<string, string>;
  };
}

const emptyProfile: ProfileValue = {
  graduationYear: null,
  specialty: null,
  additionalDegrees: [],
  availableForRecruiting: false,
  availableForMentoring: false,
  remindersEnabled: true,
};

interface ProfileEditorProps {
  firstVisit?: boolean;
}

export default function ProfileEditor({ firstVisit = false }: ProfileEditorProps) {
  const router = useRouter();
  const [loadFailed, setLoadFailed] = useState(false);
  const [profile, setProfile] = useState<ProfileValue>(emptyProfile);
  const [additionalDegrees, setAdditionalDegrees] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [unauthorized, setUnauthorized] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  useEffect(() => {
    let active = true;
    void fetch("/api/profile")
      .then(async (response) => {
        if (response.status === 401) {
          if (active) setUnauthorized(true);
          return;
        }
        if (!response.ok) throw new Error("Impossible de charger votre profil.");
        const result = (await response.json()) as ProfileResponse;
        if (active) {
          setProfile(result.profile);
          setAdditionalDegrees(result.profile.additionalDegrees.join("\n"));
        }
      })
      .catch((caught: unknown) => {
        if (active) {
          setLoadFailed(true);
          setError(caught instanceof Error ? caught.message : "Une erreur est survenue.");
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  async function saveProfile(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true);
    setMessage("");
    setError("");
    setFieldErrors({});
    try {
      const csrfToken = readCookie("__Host-alumni_csrf");
      const response = await fetch("/api/profile", {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          "x-csrf-token": csrfToken,
        },
        body: JSON.stringify({
          ...profile,
          additionalDegrees: additionalDegrees
            .split("\n")
            .map((degree) => degree.trim())
            .filter(Boolean),
        }),
      });
      const result = (await response.json().catch(() => ({}))) as ProfileResponse & ErrorResponse;
      if (!response.ok) {
        setFieldErrors(result.error?.fields ?? {});
        throw new Error(result.error?.message ?? "Le profil n’a pas pu être enregistré.");
      }
      if (firstVisit) {
        router.replace("/contribution");
        return;
      }
      setProfile(result.profile);
      setAdditionalDegrees(result.profile.additionalDegrees.join("\n"));
      setMessage("Votre profil a bien été enregistré.");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Une erreur est survenue.");
    } finally {
      setSaving(false);
    }
  }

  if (loading) {
    return <div className={styles.state}>Ouverture de votre profil…</div>;
  }
  if (loadFailed)
    return (
      <div className={styles.state} role="alert">
        {error}
        <a href={firstVisit ? "/profil/promotion" : "/profil"}>Réessayer</a>
      </div>
    );
  if (unauthorized) {
    return (
      <div className={styles.state}>
        <strong>Votre session n’est plus active.</strong>
        <a href="/">Revenir à la connexion</a>
      </div>
    );
  }

  const yearField = (
    <label>
      <span>
        Année de diplôme <b>obligatoire</b>
      </span>
      <input
        type="number"
        inputMode="numeric"
        placeholder="Ex. 2020"
        min="1950"
        max="2200"
        required
        value={profile.graduationYear ?? ""}
        aria-invalid={Boolean(fieldErrors.graduationYear)}
        onChange={(event) =>
          setProfile({
            ...profile,
            graduationYear: event.target.value ? Number(event.target.value) : null,
          })
        }
      />
      {fieldErrors.graduationYear && <small>{fieldErrors.graduationYear}</small>}
    </label>
  );

  if (firstVisit)
    return (
      <form className={styles.welcome} onSubmit={saveProfile}>
        <div className={styles.fields}>{yearField}</div>
        {error && (
          <p className={styles.error} role="alert">
            {error}
          </p>
        )}
        <div className={styles.actions}>
          <button type="submit" disabled={saving}>
            {saving ? "Enregistrement…" : "Continuer vers mon activité"}
            <span aria-hidden="true">→</span>
          </button>
        </div>
      </form>
    );

  return (
    <form className={styles.form} onSubmit={saveProfile} noValidate>
      <section className={styles.section} aria-labelledby="parcours-title">
        <div className={styles.sectionHeading}>
          <div>
            <h2 id="parcours-title">Ma formation</h2>
          </div>
        </div>

        <div className={styles.fields}>
          {yearField}

          <label>
            <span>
              Spécialité <em>facultatif</em>
            </span>
            <input
              value={profile.specialty ?? ""}
              placeholder="Ex. IOT et Data"
              onChange={(event) => setProfile({ ...profile, specialty: event.target.value })}
            />
          </label>

          <label className={styles.wideField}>
            <span>
              Diplômes complémentaires <em>facultatif · un par ligne</em>
            </span>
            <textarea
              rows={3}
              value={additionalDegrees}
              placeholder={"Double diplôme…\nCertification complémentaire…"}
              onChange={(event) => setAdditionalDegrees(event.target.value)}
            />
          </label>
        </div>
      </section>

      <section className={styles.section} aria-labelledby="ouverture-title">
        <div className={styles.sectionHeading}>
          <div>
            <h2 id="ouverture-title">Vos préférences</h2>
            <p>Vous pouvez modifier ces préférences à tout moment.</p>
          </div>
        </div>

        <div className={styles.preferences}>
          <Toggle
            label="Je suis disponible pour des opportunités de recrutement"
            checked={profile.availableForRecruiting}
            onChange={(checked) => setProfile({ ...profile, availableForRecruiting: checked })}
          />
          <Toggle
            label="Je suis disponible pour du mentorat"
            checked={profile.availableForMentoring}
            onChange={(checked) => setProfile({ ...profile, availableForMentoring: checked })}
          />
          <Toggle
            label="Recevoir les rappels d’actualisation"
            checked={profile.remindersEnabled}
            onChange={(checked) => setProfile({ ...profile, remindersEnabled: checked })}
          />
        </div>
      </section>

      <aside className={styles.privacy}>
        <div>
          <p>Seul votre compte donne accès à vos coordonnées et à vos préférences de contact.</p>
        </div>
      </aside>

      {message && <p className={styles.success}>{message}</p>}
      {error && <p className={styles.error}>{error}</p>}

      <div className={styles.actions}>
        {message && <a href="/contribution">Continuer vers mon activité →</a>}
        <button type="submit" disabled={saving}>
          {saving ? "Enregistrement…" : "Enregistrer mon profil"}
          <span aria-hidden="true">→</span>
        </button>
      </div>
    </form>
  );
}

function Toggle({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label className={styles.toggleRow}>
      <span>{label}</span>
      <input
        type="checkbox"
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
      />
      <i aria-hidden="true" />
    </label>
  );
}

function readCookie(name: string): string {
  const prefix = `${name}=`;
  const cookie = document.cookie
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(prefix));
  return cookie?.slice(prefix.length) ?? "";
}
