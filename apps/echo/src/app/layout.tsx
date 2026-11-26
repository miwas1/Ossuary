import "@ossuary/skeleton/costumes.css";
import type { ReactNode } from "react";

export const metadata = { title: "Echo · Ossuary", description: "Echo, the skeleton's test app: one-sentence epitaphs." };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body data-costume="crypt" className="bone-root" style={{ margin: 0, minHeight: "100vh" }}>
        {children}
      </body>
    </html>
  );
}
