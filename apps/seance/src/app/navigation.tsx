"use client";

import { AppHeader } from "@ossuary/skeleton/ui";
import { usePathname } from "next/navigation.js";

const links = [{ href: "/", label: "Practice" }, { href: "/safety", label: "Safety" }, { href: "/bones", label: "Bones" }];

export function Navigation() {
  const path = usePathname();
  return (
    <AppHeader
      name="Séance"
      icon="activity"
      note="Practice only · No sign-in"
      links={links.map((link) => ({ ...link, active: link.href === "/" ? path === "/" || path.startsWith("/room/") || path.startsWith("/scorecard/") : path === link.href }))}
    />
  );
}
