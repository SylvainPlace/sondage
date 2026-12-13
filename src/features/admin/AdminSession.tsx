"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import type { FormEvent, ReactNode } from "react";

import LogoutButton from "@/components/navigation/LogoutButton";

import styles from "./AdminSession.module.css";

const endpoint = "/api/auth/reauthenticate";

function request(url: string, method?: string, body?: object) {
  if (!method || method === "GET") return fetch(url);
  const csrf = document.cookie
    .split("; ")
    .find((part) => part.startsWith("__Host-alumni_csrf="))
    ?.split("=")[1];
  return fetch(url, {
    method,
    headers: { "Content-Type": "application/json", "x-csrf-token": csrf ?? "" },
    body: JSON.stringify(body),
  });
}

const AdminFetch = createContext(request);
export function useAdminFetch() {
  return useContext(AdminFetch);
}

interface AdminSessionProps {
  children: ReactNode;
}

export default function AdminSession({ children }: AdminSessionProps) {
  const [locked, setLocked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  const pending = useRef<((confirmed: boolean) => void)[]>([]);
  const generation = useRef(0);

  const adminFetch = useCallback(async (url: string, method = "GET", body?: object) => {
    const version = generation.current;
    let response = await request(url, method, body);
    if (response.status === 428) {
      if (version === generation.current) {
        setLocked(true);
        const confirmed = await new Promise<boolean>((resolve) => pending.current.push(resolve));
        if (!confirmed) return response;
      }
      response = await request(url, method, body);
    }
    if (response.status === 401) window.location.replace("/");
    return response;
  }, []);

  useEffect(
    () => () => {
      pending.current.splice(0).forEach((resolve) => resolve(false));
    },
    [],
  );

  useEffect(() => {
    if (locked) dialog.current?.showModal();
    else dialog.current?.close();
  }, [locked]);

  async function confirm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget;
    setBusy(true);
    setError("");
    try {
      const response = await request(endpoint, "POST", {
        password: new FormData(form).get("password"),
      });
      form.reset();
      if (response.status === 204) {
        generation.current++;
        setLocked(false);
        pending.current.splice(0).forEach((resolve) => resolve(true));
      } else if (response.status === 401) {
        const result = await response.json();
        if (result.error?.code === "unauthorized") window.location.replace("/");
        else setError("Mot de passe incorrect. Réessayez.");
      } else if (response.status === 429) {
        setError("Trop de tentatives. Réessayez dans quelques minutes.");
      } else {
        setError("Confirmation impossible. Réessayez.");
      }
    } catch {
      setError("Vérifiez votre connexion et réessayez.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <AdminFetch.Provider value={adminFetch}>
      {children}
      <dialog
        ref={dialog}
        className={styles.dialog}
        aria-labelledby="admin-auth-title"
        onCancel={(event) => event.preventDefault()}
      >
        <h2 id="admin-auth-title">Confirmez votre identité</h2>
        <form onSubmit={confirm}>
          <label>
            Mot de passe
            <input
              autoFocus
              required
              type="password"
              name="password"
              autoComplete="current-password"
              disabled={busy}
            />
          </label>
          {error && <p role="alert">{error}</p>}
          <button disabled={busy}>{busy ? "Vérification…" : "Continuer"}</button>
          <a href="/">Retour au cockpit</a>
        </form>
        <LogoutButton />
      </dialog>
    </AdminFetch.Provider>
  );
}
