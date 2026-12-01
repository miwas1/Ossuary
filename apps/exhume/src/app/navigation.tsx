"use client";

import { AppHeader } from "@ossuary/skeleton/ui";
import { usePathname } from "next/navigation.js";

const links = [{ href: "/", label: "Quotes" }, { href: "/outbox", label: "Outbox" }, { href: "/settings", label: "Rates" }, { href: "/bones", label: "Bones" }];

export function Navigation() {
  const path = usePathname();
  return (
    <AppHeader
      name="Exhume"
      icon="stack"
      note="Demo workspace · No emails sent"
      links={links.map((link) => ({ ...link, active: link.href === "/" ? path === "/" || path.startsWith("/c/") : path === link.href || (link.href === "/outbox" && path.startsWith("/draft/")) }))}
    />
  );
}
