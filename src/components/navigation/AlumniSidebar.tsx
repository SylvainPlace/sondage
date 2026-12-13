import { NilLogo } from "@/components/ui/NilLogo";

import LogoutButton from "./LogoutButton";
import styles from "./AlumniSidebar.module.css";

export type AlumniSection = "cockpit" | "profile" | "explorer" | "ideas";

interface AlumniSidebarProps {
  publicPage?: boolean;
  active?: AlumniSection;
  children?: React.ReactNode;
}

const links: Array<{ key: AlumniSection; href: string; label: string }> = [
  { key: "cockpit", href: "/", label: "Cockpit" },
  { key: "profile", href: "/profil", label: "Mon profil" },
  { key: "explorer", href: "/explorer", label: "Explorer" },
  { key: "ideas", href: "/idees", label: "Idées" },
];

export default function AlumniSidebar({ active, children, publicPage }: AlumniSidebarProps) {
  return (
    <aside className={styles.sidebar}>
      <a className={styles.logoLink} href="/" aria-label="Retour au cockpit">
        <NilLogo priority size="compact" />
      </a>
      <nav aria-label="Navigation principale">
        {links.map((link) => (
          <a
            key={link.key}
            href={link.href}
            aria-current={active === link.key ? "page" : undefined}
          >
            {link.label}
          </a>
        ))}
      </nav>
      {children}
      {!publicPage && <LogoutButton />}
      <p>Seules les statistiques du groupe sont partagées.</p>
    </aside>
  );
}
