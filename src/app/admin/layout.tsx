import type { ReactNode } from "react";

import AdminNavigation from "@/components/navigation/AdminNavigation";

import styles from "./layout.module.css";

export default function AdminLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <AdminNavigation />
      <div className={styles.content}>{children}</div>
    </>
  );
}
