"use client";

import { useEffect, useState } from "react";

import AlumniSidebar from "@/components/navigation/AlumniSidebar";
import PublicHome from "@/features/home/PublicHome";

import AlumniCockpit, { type CockpitData } from "./AlumniCockpit";
import styles from "./CockpitLoader.module.css";

export default function CockpitLoader() {
  const [data, setData] = useState<CockpitData | null>(null);
  const [publicFallback, setPublicFallback] = useState(false);
  const [error, setError] = useState(false);

  useEffect(() => {
    let active = true;
    void fetch("/api/cockpit")
      .then(async (response) => {
        if (response.status === 401) {
          if (active) setPublicFallback(true);
          return;
        }
        if (!response.ok) throw new Error("cockpit_unavailable");
        const result = (await response.json()) as CockpitData;
        if (active) setData(result);
      })
      .catch(() => {
        if (active) setError(true);
      });
    return () => {
      active = false;
    };
  }, []);

  if (publicFallback) return <PublicHome />;
  if (data) return <AlumniCockpit data={data} />;
  return (
    <>
      <AlumniSidebar active="cockpit" />
      <main className={styles.state} aria-live="polite">
        {error ? (
          <>
            <strong>Le cockpit n’est pas disponible pour le moment.</strong>
            <a href="/">Réessayer</a>
          </>
        ) : (
          <>
            <span aria-hidden="true" />
            <p>Chargement du cockpit…</p>
          </>
        )}
      </main>
    </>
  );
}
