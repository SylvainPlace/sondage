"use client";

import { useState } from "react";

import styles from "./AlumniSidebar.module.css";

export default function LogoutButton() {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  async function logout() {
    setBusy(true);
    setFailed(false);
    try {
      const csrf = document.cookie
        .split("; ")
        .find((part) => part.startsWith("__Host-alumni_csrf="))
        ?.split("=")[1];
      const response = await fetch("/api/auth/sessions", {
        method: "DELETE",
        headers: { "Content-Type": "application/json", "x-csrf-token": csrf ?? "" },
        body: JSON.stringify({ sessionId: "current" }),
      });
      if (!response.ok && response.status !== 401) throw new Error();
      window.location.replace("/");
    } catch {
      setFailed(true);
      setBusy(false);
    }
  }

  return (
    <div className={styles.logout}>
      <button type="button" disabled={busy} onClick={logout}>
        <svg
          width="17"
          height="17"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M10 4H4v16h6M10 12h11m-5-5 5 5-5 5" />
        </svg>
        {busy ? "Déconnexion…" : "Se déconnecter"}
      </button>
      {failed && <span role="alert">Déconnexion impossible. Réessayez.</span>}
    </div>
  );
}
