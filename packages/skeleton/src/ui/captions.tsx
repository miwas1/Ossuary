// Large live captions for a spoken exchange (UX: every spoken line is also text). The newest line is announced politely.
export interface CaptionLine {
  id: string | number;
  speaker: "examiner" | "student";
  text: string;
}
export function Captions({ lines, speakerNames = { examiner: "Examiner", student: "You" }, empty = "Captions appear here." }: { lines: readonly CaptionLine[]; speakerNames?: { examiner: string; student: string }; empty?: string }) {
  return (
    <div className="bone-captions" data-bone="captions" role="log" aria-live="polite" aria-label="Captions">
      {lines.length === 0 ? (
        <p className="bone-muted">{empty}</p>
      ) : (
        lines.map((l) => (
          <p key={l.id} data-speaker={l.speaker}>
            <strong>{speakerNames[l.speaker]}: </strong>
            {l.text}
          </p>
        ))
      )}
    </div>
  );
}
