// Marks AI output, so people always know they are dealing with AI (UX-03).
export function AIBadge({ label = "AI", detail }: { label?: string; detail?: string }) {
  const name = `AI-generated${detail ? `: ${detail}` : ""}`;
  return (
    <span className="bone-badge" data-bone="ai-badge" role="note" aria-label={name} title={name}>
      <span aria-hidden="true">✦</span>
      {label}
    </span>
  );
}
