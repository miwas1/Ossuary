import "@ossuary/skeleton/costumes.css";
import "./globals.css";
import type { ReactNode } from "react";
export const metadata = { title: "Exhume · Ossuary", description: "Exhume compares messy supplier quotes into one landed-cost comparison in naira, with a citation on every figure." };
export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body data-costume="crypt" className="bone-root" style={{ margin: 0, minHeight: "100vh" }}>
        <div className="ex-shell">
          <nav className="ex-nav" aria-label="Exhume">
            <strong>Exhume</strong>
            <a href="/">Upload</a>
            <a href="/outbox">Outbox</a>
            <a href="/settings">Settings</a>
            <a href="/bones">Bones</a>
            <span className="ex-demo">Demo workspace: no sign-in, demo rates, nothing is ever sent.</span>
          </nav>
          {children}
        </div>
      </body>
    </html>
  );
}
