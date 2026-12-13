"use client";

import Script from "next/script";
import { FormEvent, useEffect, useRef, useState } from "react";

import styles from "./AlumniAccess.module.css";

type Mode = "login" | "activation" | "recovery";
type ActivationStep = "email" | "code" | "password" | "complete";

interface ApiError {
  error?: { message?: string };
}

declare global {
  interface Window {
    turnstile?: {
      render(
        container: HTMLElement,
        options: {
          sitekey: string;
          action: string;
          theme: "light";
          size: "flexible";
          callback: (token: string) => void;
          "expired-callback": () => void;
          "error-callback": () => void;
        },
      ): string;
      reset(widgetId: string): void;
      remove(widgetId: string): void;
    };
  }
}

const siteKey = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY ?? "0x4AAAAAAE8u33ydjKJIymgp";
const beta = process.env.NEXT_PUBLIC_ISOLATED_BETA === "true";

export default function AlumniAccess() {
  const [mode, setMode] = useState<Mode>("login");
  const [activationStep, setActivationStep] = useState<ActivationStep>("email");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [activationToken, setActivationToken] = useState("");
  const [turnstileToken, setTurnstileToken] = useState("");
  const [scriptReady, setScriptReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const turnstileContainer = useRef<HTMLDivElement>(null);
  const widgetId = useRef<string | null>(null);

  useEffect(() => {
    if (
      mode === "login" ||
      activationStep !== "email" ||
      !scriptReady ||
      !window.turnstile ||
      !turnstileContainer.current ||
      widgetId.current
    ) {
      return;
    }

    const turnstile = window.turnstile;
    widgetId.current = turnstile.render(turnstileContainer.current, {
      sitekey: siteKey,
      action: mode,
      theme: "light",
      size: "flexible",
      callback: setTurnstileToken,
      "expired-callback": () => setTurnstileToken(""),
      "error-callback": () => setTurnstileToken(""),
    });
    return () => {
      if (widgetId.current) turnstile.remove(widgetId.current);
      widgetId.current = null;
    };
  }, [activationStep, mode, scriptReady]);

  function selectMode(nextMode: Mode) {
    setMode(nextMode);
    setActivationStep("email");
    setPassword("");
    setCode("");
    setActivationToken("");
    setTurnstileToken("");
    setError("");
    setMessage("");
  }

  async function submitLogin(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await run(async () => {
      await api("/api/auth/login", { email, password });
      window.location.assign("/profil");
    });
  }

  async function requestCode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!turnstileToken) {
      setError("Validez d’abord la vérification anti-robot.");
      return;
    }
    await run(async () => {
      const result = await api<{ message: string }>(`/api/auth/${mode}/request`, {
        email,
        turnstileToken,
      });
      setMessage(result.message);
      setActivationStep("code");
    });
  }

  async function recover(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await run(async () => {
      await api("/api/auth/recovery/complete", { email, code, password });
      selectMode("login");
      setMessage("Mot de passe modifié. Reconnectez-vous avec votre nouveau mot de passe.");
    });
  }

  async function verifyCode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await run(async () => {
      const result = await api<{ activationToken: string }>("/api/auth/activation/verify", {
        email,
        code,
      });
      setActivationToken(result.activationToken);
      setMessage("Adresse confirmée. Choisissez maintenant votre mot de passe.");
      setActivationStep("password");
    });
  }

  async function completeActivation(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await run(async () => {
      await api("/api/auth/activation/complete", { activationToken, password });
      window.location.assign("/profil");
    });
  }

  async function run(operation: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await operation();
    } catch (caught) {
      if (widgetId.current) {
        setTurnstileToken("");
        window.turnstile?.reset(widgetId.current);
      }
      setError(caught instanceof Error ? caught.message : "Une erreur est survenue.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className={styles.card} aria-labelledby="access-title">
      {!beta && (
        <>
          <Script
            src="https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit"
            strategy="afterInteractive"
            onReady={() => setScriptReady(true)}
          />

          <div className={styles.tabs} role="tablist" aria-label="Accès alumni">
            <button
              type="button"
              role="tab"
              disabled={busy}
              aria-selected={mode !== "activation"}
              className={mode !== "activation" ? styles.activeTab : ""}
              onClick={() => selectMode("login")}
            >
              Se connecter
            </button>
            <button
              type="button"
              role="tab"
              disabled={busy}
              aria-selected={mode === "activation"}
              className={mode === "activation" ? styles.activeTab : ""}
              onClick={() => selectMode("activation")}
            >
              Première visite
            </button>
          </div>
        </>
      )}

      <div className={styles.content}>
        <h2 id="access-title">
          {mode === "login"
            ? "Connexion"
            : mode === "recovery"
              ? activationStep === "email"
                ? "Mot de passe oublié"
                : "Nouveau mot de passe"
              : activationTitle(activationStep)}
        </h2>
        <p className={styles.hint}>
          {mode === "login"
            ? beta
              ? "Bêta du bureau · Utilisez les identifiants de test fournis. Saisissez uniquement des données fictives. Les e-mails sont désactivés."
              : "Utilisez l’adresse et le mot de passe associés à votre compte alumni."
            : mode === "recovery"
              ? activationStep === "email"
                ? "Indiquez l’adresse e-mail de votre compte alumni."
                : "Le code reste valable 10 minutes. Choisissez un mot de passe d’au moins 6 caractères."
              : activationHint(activationStep, email)}
        </p>

        {mode === "login" && (
          <form className={styles.form} onSubmit={submitLogin}>
            <EmailField value={email} onChange={setEmail} />
            <PasswordField
              value={password}
              onChange={setPassword}
              autoComplete="current-password"
            />
            <SubmitButton busy={busy}>Me connecter</SubmitButton>
            {!beta && (
              <button
                className={styles.textButton}
                type="button"
                disabled={busy}
                onClick={() => selectMode("recovery")}
              >
                Mot de passe oublié ?
              </button>
            )}
          </form>
        )}

        {mode !== "login" && activationStep === "email" && (
          <form className={styles.form} onSubmit={requestCode}>
            <EmailField value={email} onChange={setEmail} />
            <div ref={turnstileContainer} className={styles.turnstile} />
            <SubmitButton busy={busy}>Recevoir mon code</SubmitButton>
          </form>
        )}

        {mode !== "login" && activationStep === "code" && (
          <form className={styles.form} onSubmit={mode === "recovery" ? recover : verifyCode}>
            <label>
              Code à 6 chiffres
              <input
                value={code}
                onChange={(event) => setCode(event.target.value.replace(/\D/g, "").slice(0, 6))}
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="[0-9]{6}"
                required
                className={styles.codeInput}
              />
            </label>
            {mode === "recovery" && (
              <PasswordField value={password} onChange={setPassword} autoComplete="new-password" />
            )}
            <SubmitButton busy={busy}>
              {mode === "recovery" ? "Modifier mon mot de passe" : "Vérifier le code"}
            </SubmitButton>
            <button
              className={styles.textButton}
              type="button"
              disabled={busy}
              onClick={() => selectMode(mode)}
            >
              Demander un autre code
            </button>
          </form>
        )}

        {mode === "activation" && activationStep === "password" && (
          <form className={styles.form} onSubmit={completeActivation}>
            <PasswordField value={password} onChange={setPassword} autoComplete="new-password" />
            <SubmitButton busy={busy}>Finaliser mon compte</SubmitButton>
          </form>
        )}

        {mode === "recovery" && (
          <button
            className={styles.textButton}
            type="button"
            disabled={busy}
            onClick={() => selectMode("login")}
          >
            Retour à la connexion
          </button>
        )}
        {message && (
          <p role="status" className={styles.success}>
            {message}
          </p>
        )}
        {error && (
          <p role="alert" className={styles.error}>
            {error}
          </p>
        )}
      </div>
    </section>
  );
}

function EmailField({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return (
    <label>
      Adresse e-mail
      <input
        type="email"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        autoComplete="email"
        placeholder="prenom.nom@exemple.fr"
        required
      />
    </label>
  );
}

function PasswordField({
  value,
  onChange,
  autoComplete,
}: {
  value: string;
  onChange: (value: string) => void;
  autoComplete: "current-password" | "new-password";
}) {
  return (
    <label>
      {autoComplete === "new-password" ? "Nouveau mot de passe" : "Mot de passe"}
      <input
        type="password"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        autoComplete={autoComplete}
        minLength={6}
        required
      />
    </label>
  );
}

function SubmitButton({ busy, children }: { busy: boolean; children: React.ReactNode }) {
  return (
    <button className={styles.submit} type="submit" disabled={busy}>
      {busy ? "Un instant…" : children}
      <span aria-hidden="true">↗</span>
    </button>
  );
}

function activationTitle(step: ActivationStep): string {
  if (step === "code") return "Consultez votre boîte mail.";
  if (step === "password") return "Choisir un mot de passe";
  if (step === "complete") return "Compte activé";
  return "Activer mon compte";
}

function activationHint(step: ActivationStep, email: string): string {
  if (step === "code") {
    return `Saisissez le code envoyé à ${email || "votre adresse"}. Il reste valable 10 minutes.`;
  }
  if (step === "password") return "Choisissez un mot de passe d’au moins 6 caractères.";
  if (step === "complete") return "Vous pouvez désormais accéder à votre espace personnel.";
  return "Votre adresse doit avoir été préinscrite par l’équipe NIL.";
}

async function api<T = Record<string, unknown>>(url: string, body: object): Promise<T> {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const result = (await response.json().catch(() => ({}))) as T & ApiError;
  if (!response.ok) throw new Error(result.error?.message ?? "La demande n’a pas abouti.");
  return result;
}
