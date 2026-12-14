import { NilLogo } from "@/components/ui/NilLogo";
import AlumniAccess from "@/features/auth/AlumniAccess";

import styles from "@/app/page.module.css";

export default function PublicHome() {
  return (
    <main className={styles.home}>
      <header>
        <NilLogo priority transparent size="compact" />
        <h1>Les parcours des alumni NIL</h1>
        <p>
          Retrouvez les métiers exercés après l’école et comparez votre rémunération aux salaires
          déclarés par les alumni.
        </p>
        <p>Les statistiques sont publiées à partir de trois personnes par groupe.</p>
      </header>
      <AlumniAccess />
    </main>
  );
}
