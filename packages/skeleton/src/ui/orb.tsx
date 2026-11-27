// A voice orb: its size follows an audio level between 0 and 1, and a label says in words what it is doing, so it
// never carries meaning by motion alone. Under prefers-reduced-motion the CSS holds it still (WCAG 2.3.3).
export type OrbState = "idle" | "listening" | "speaking" | "thinking";
const LABELS: Record<OrbState, string> = { idle: "Waiting", listening: "Listening to you", speaking: "The examiner is speaking", thinking: "The examiner is thinking" };
export const clampLevel = (n: number) => (Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0);
export function Orb({ level = 0, state = "idle", label }: { level?: number; state?: OrbState; label?: string }) {
  const l = clampLevel(level);
  const name = label ?? LABELS[state];
  return (
    <div className="bone-orb" data-bone="orb" data-state={state} data-level={l.toFixed(2)} role="img" aria-label={name} style={{ ["--bone-orb-level" as string]: String(l) }}>
      <span aria-hidden="true" className="bone-orb-core" />
    </div>
  );
}
