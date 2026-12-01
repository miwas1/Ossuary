import type { ReactNode } from "react";

const icons = {
  file: "M6 3h8l4 4v14H6z M14 3v5h4 M9 12h6 M9 16h6",
  stack: "m12 3 9 5-9 5-9-5z M3 12l9 5 9-5 M3 16l9 5 9-5",
  upload: "M12 16V4 M7 9l5-5 5 5 M4 15v5h16v-5",
  table: "M4 5h16v14H4z M4 10h16 M10 10v9 M4 15h16",
  mail: "M3 5h18v14H3z M3 6l9 7 9-7",
  check: "m5 12 4 4L19 6",
  shield: "M12 3 4 6v5c0 5 3 8 8 10 5-2 8-5 8-10V6z M9 12l2 2 4-4",
  activity: "M3 12h4l2-6 4 12 2-6h6",
  mic: "M9 6a3 3 0 0 1 6 0v6a3 3 0 0 1-6 0z M5 11v1a7 7 0 0 0 14 0v-1 M12 19v3",
  keyboard: "M3 6h18v12H3z M6 10h1 M10 10h1 M14 10h1 M18 10h.1 M6 14h1 M10 14h8",
  clock: "M12 3a9 9 0 1 1 0 18 9 9 0 0 1 0-18z M12 7v5l3 2",
  chart: "M4 3v17h17 M8 16v-4 M13 16V8 M18 16V5",
  warning: "M12 3 2 20h20z M12 9v4 M12 16h.01",
} as const;

export type AppIconName = keyof typeof icons;

export function AppIcon({ name }: { name: AppIconName }) {
  return (
    <svg aria-hidden="true" focusable="false" className="bone-app-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round">
      <path d={icons[name]} />
    </svg>
  );
}

export function AppHeader({ name, icon, links, note }: { name: string; icon: AppIconName; links: { href: string; label: string; active: boolean }[]; note: string }) {
  return (
    <header className="bone-app-header">
      <div className="bone-app-shell bone-app-header-inner">
        <a className="bone-app-skip" href="#page-content">Skip to content</a>
        <a href="/" className="bone-app-brand"><span><AppIcon name={icon} /></span>{name}</a>
        <nav aria-label={name}>
          {links.map(({ href, label, active }) => <a key={href} href={href} aria-current={active ? "page" : undefined}>{label}</a>)}
        </nav>
        <span className="bone-app-header-note">{note}</span>
      </div>
    </header>
  );
}

export function PageHeading({ title, children, actions, label }: { title: string; children?: ReactNode; actions?: ReactNode; label?: string }) {
  return (
    <header className="bone-page-heading">
      <div>
        {label ? <p className="bone-kicker">{label}</p> : null}
        <h1>{title}</h1>
        {children ? <div className="bone-page-description">{children}</div> : null}
      </div>
      {actions ? <div className="bone-actions">{actions}</div> : null}
    </header>
  );
}
