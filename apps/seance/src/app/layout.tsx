import "@ossuary/skeleton/costumes.css";
import "./globals.css";
import type { ReactNode } from "react";
import { ReportControl } from "./report-control.tsx";

export const metadata = { title: "Séance · Ossuary", description: "Séance: WAEC and JAMB practice with an AI examiner, aloud or typed, ending in a scorecard that cites the syllabus topic for every question." };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body data-costume="seance" className="bone-root" style={{ margin: 0, minHeight: "100vh" }}>
        <div className="se-shell">
          <nav className="se-nav" aria-label="Séance">
            <strong>Séance</strong>
            <a href="/">Practice</a>
            <a href="/safety">Safety</a>
            <a href="/bones">Bones</a>
            <span className="se-spacer" />
            <span className="bone-muted se-small">Practice only. No sign-in. Nothing is shared.</span>
          </nav>
          {children}
          <footer className="se-footer">
            <ReportControl />
          </footer>
        </div>
      </body>
    </html>
  );
}
