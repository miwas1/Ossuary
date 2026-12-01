import "@ossuary/skeleton/costumes.css";
import "./globals.css";
import type { ReactNode } from "react";
import { Navigation } from "./navigation.tsx";
import { ReportControl } from "./report-control.tsx";

export const metadata = { title: "Séance · Ossuary", description: "Practise WAEC and JAMB Mathematics and Biology with an AI examiner, by voice or text." };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body data-costume="seance" className="bone-root bone-app">
        <Navigation />
        <div id="page-content" tabIndex={-1} className="bone-app-shell bone-app-body">{children}</div>
        <footer className="bone-app-footer">
          <div className="bone-app-shell bone-app-footer-inner">
            <span>Séance · Private exam practice</span>
            <ReportControl />
          </div>
        </footer>
      </body>
    </html>
  );
}
