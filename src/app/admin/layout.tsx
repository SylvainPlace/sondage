import type { ReactNode } from "react";

import AdminNavigation from "@/components/navigation/AdminNavigation";
import AdminSession from "@/features/admin/AdminSession";

import styles from "./layout.module.css";

export default function AdminLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <AdminNavigation />
      <div className={styles.content}>
        <AdminSession>{children}</AdminSession>
      </div>
    </>
  );
}
