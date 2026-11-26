// Removed and added lines, marked with text as well as colour (UX-02).
import { diffLines } from "./diff.ts";
import { StateNotice, type ViewState } from "./state-notice.tsx";

const MARK = { same: " ", del: "−", add: "+" } as const;
const SAY = { same: "unchanged", del: "removed", add: "added" } as const;

export function DiffView({ before, after, label = "Changes", state = "ready" }: { before: string; after: string; label?: string; state?: ViewState }) {
  if (state !== "ready") return <StateNotice state={state} />;
  const lines = diffLines(before, after);
  if (lines.every((l) => l.op === "same")) return <StateNotice state="empty">No changes.</StateNotice>;
  return (
    <figure className="bone-card" data-bone="diff-view">
      <figcaption className="bone-label">{label}</figcaption>
      <ol className="bone-diff">
        {lines.map((l, i) => (
          <li key={i} data-op={l.op}>
            <span aria-hidden="true">{MARK[l.op]} </span>
            <span className="bone-sr">{l.op === "same" ? "" : `${SAY[l.op]}: `}</span>
            {l.text}
          </li>
        ))}
      </ol>
    </figure>
  );
}
