import "@ossuary/skeleton/costumes.css";
import type { ReactNode } from "react";
export const metadata = { title: "Séance · Ossuary", description: "Séance: WAEC and JAMB practice with an AI examiner, aloud or typed, ending in a scorecard that cites the syllabus topic for every question." };
export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body data-costume="seance" className="bone-root" style={{ margin: 0, minHeight: "100vh" }}>
        {children}
      </body>
    </html>
  );
}
