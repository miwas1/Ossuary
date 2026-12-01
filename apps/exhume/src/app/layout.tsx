import "@ossuary/skeleton/costumes.css";
import "./globals.css";
import type { ReactNode } from "react";
import { Navigation } from "./navigation.tsx";

export const metadata = { title: "Exhume · Ossuary", description: "Compare supplier quotes in naira, with a source for every figure." };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body data-costume="crypt" className="bone-root bone-app">
        <Navigation />
        <div id="page-content" tabIndex={-1} className="bone-app-shell bone-app-body">{children}</div>
        <footer className="bone-app-footer">
          <div className="bone-app-shell bone-app-footer-inner">
            <span>Exhume · Part of Ossuary</span>
            <span>Demo rates · No sign-in · No emails sent</span>
          </div>
        </footer>
      </body>
    </html>
  );
}
