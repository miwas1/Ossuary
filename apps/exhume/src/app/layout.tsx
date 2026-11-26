import "@ossuary/skeleton/costumes.css";
import type { ReactNode } from "react";

export const metadata = { title: "Exhume · Ossuary", description: "Exhume: compares messy supplier quotes and shows one landed-cost comparison in naira, with a citation on every figure." };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body data-costume="crypt" className="bone-root" style={{ margin: 0, minHeight: "100vh" }}>
        {children}
      </body>
    </html>
  );
}
