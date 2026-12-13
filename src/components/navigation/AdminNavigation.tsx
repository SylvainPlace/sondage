"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

import AlumniSidebar from "./AlumniSidebar";

const sections = [
  ["comptes", "Comptes"],
  ["emails", "Invitations et rappels"],
  ["taxonomies", "Catégories"],
  ["suppressions", "Suppressions"],
] as const;

export default function AdminNavigation() {
  const pathname = usePathname();
  return (
    <AlumniSidebar>
      <nav aria-label="Administration">
        {sections.map(([slug, label]) => {
          const href = "/admin/" + slug;
          return (
            <Link key={slug} href={href} aria-current={pathname === href ? "page" : undefined}>
              {label}
            </Link>
          );
        })}
      </nav>
    </AlumniSidebar>
  );
}
