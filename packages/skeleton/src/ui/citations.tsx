// Sources behind an answer or a score, with the quoted moment (UX-02, UX-04).
import { StateNotice, type ViewState } from "./state-notice.tsx";

export interface Citation {
  id: string;
  label: string;
  href?: string;
  quote?: string;
}

export function Citations({ items, state = "ready", title = "Sources" }: { items: readonly Citation[]; state?: ViewState; title?: string }) {
  if (state !== "ready") return <StateNotice state={state} />;
  if (items.length === 0) return <StateNotice state="empty">No sources cited.</StateNotice>;
  return (
    <section className="bone-card" data-bone="citations" aria-label={title}>
      <h3>{title}</h3>
      <ol className="bone-citations">
        {items.map((c) => (
          <li key={c.id} id={`cite-${c.id}`}>
            {c.href ? <a href={c.href}>{c.label}</a> : c.label}
            {c.quote ? <blockquote>{c.quote}</blockquote> : null}
          </li>
        ))}
      </ol>
    </section>
  );
}
