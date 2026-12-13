import type { ReactNode } from "react";

import AlumniSidebar, { type AlumniSection } from "./AlumniSidebar";
import styles from "./AlumniPage.module.css";

interface AlumniPageProps {
  section: AlumniSection;
  title: string;
  narrow?: boolean;
  children: ReactNode;
}

export default function AlumniPage({ section, title, narrow, children }: AlumniPageProps) {
  return (
    <>
      <AlumniSidebar active={section} />
      <main className={styles.main}>
        <div className={narrow ? styles.narrow : styles.content}>
          <h1>{title}</h1>
          {children}
        </div>
      </main>
    </>
  );
}
