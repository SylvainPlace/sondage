import type { Metadata } from "next";
import { Inter } from "next/font/google";
import SessionMonitor from "@/features/auth/SessionMonitor";
import "./globals.css";

const inter = Inter({ subsets: ["latin"] });

export const metadata: Metadata = {
  title: "NIL Alumni",
  description: "La plateforme des parcours professionnels du réseau NIL",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="fr" suppressHydrationWarning>
      <body className={inter.className}>
        <SessionMonitor>{children}</SessionMonitor>
      </body>
    </html>
  );
}
