import "@ossuary/skeleton/costumes.css";
import type { ReactNode } from "react";

export const metadata = { title: "Epitaph · Ossuary", description: "Epitaph: writes a short, funny epitaph for a retired piece of software." };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body data-costume="crypt" className="bone-root" style={{ margin: 0, minHeight: "100vh" }}>
        {children}
      </body>
    </html>
  );
}
