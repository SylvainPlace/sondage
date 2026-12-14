"use client";

import { usePathname } from "next/navigation";
import { createContext, useEffect, useState, type ReactNode } from "react";

export const SessionConfirmed = createContext(false);
interface SessionMonitorProps {
  children: ReactNode;
}
export default function SessionMonitor({ children }: SessionMonitorProps) {
  const [confirmed, setConfirmed] = useState(false);
  const pathname = usePathname();
  useEffect(() => {
    if (pathname.startsWith("/prototype")) return;
    if (pathname === "/" && !document.cookie.includes("__Host-alumni_csrf=")) return;

    const controller = new AbortController();
    let lastCheck = 0;
    let checking = false;
    async function check() {
      if (document.hidden || checking) return;
      checking = true;
      lastCheck = Date.now();
      try {
        const response = await fetch("/api/auth/sessions", {
          method: "HEAD",
          cache: "no-store",
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        if (response.ok) setConfirmed(true);
        if (response.status === 401) {
          setConfirmed(false);
          window.location.replace("/");
        }
      } catch {
        // A network failure does not mean the session expired.
        lastCheck = 0;
      } finally {
        checking = false;
      }
    }
    function onActivity() {
      if (Date.now() - lastCheck >= 5 * 60_000) void check();
    }
    function onRestore(event: PageTransitionEvent) {
      if (event.persisted) void check();
    }
    void check();
    document.addEventListener("visibilitychange", check);
    window.addEventListener("pageshow", onRestore);
    window.addEventListener("pointerdown", onActivity);
    window.addEventListener("keydown", onActivity);
    return () => {
      controller.abort();
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener("pageshow", onRestore);
      window.removeEventListener("pointerdown", onActivity);
      window.removeEventListener("keydown", onActivity);
    };
  }, [pathname]);
  return <SessionConfirmed.Provider value={confirmed}>{children}</SessionConfirmed.Provider>;
}
