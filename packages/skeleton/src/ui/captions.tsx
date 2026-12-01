"use client";
// Large live captions for a spoken exchange (UX: every spoken line is also text). The newest line is announced politely.
// The box keeps the newest line in view as lines arrive or stream in, unless the reader has scrolled up to reread.
import { useEffect, useRef } from "react";

export interface CaptionLine {
  id: string | number;
  speaker: "examiner" | "student";
  text: string;
}

/** How close to the bottom (in pixels) still counts as "following along". */
const FOLLOW_SLACK = 48;

export function Captions({ lines, speakerNames = { examiner: "Examiner", student: "You" }, empty = "Captions appear here." }: { lines: readonly CaptionLine[]; speakerNames?: { examiner: string; student: string }; empty?: string }) {
  const box = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const last = lines.at(-1);

  useEffect(() => {
    const el = box.current;
    if (!el || !following.current) return;
    // Show the newest line; if it is taller than the box, show its start so it reads from the top.
    const newest = el.lastElementChild as HTMLElement | null;
    el.scrollTop = newest && newest.offsetHeight > el.clientHeight ? newest.offsetTop - el.offsetTop : el.scrollHeight;
  }, [lines.length, last?.id, last?.text]);

  return (
    <div
      ref={box}
      className="bone-captions"
      data-bone="captions"
      role="log"
      aria-live="polite"
      aria-label="Captions"
      // A scrollable region must be reachable by keyboard.
      tabIndex={0}
      onScroll={(e) => {
        const el = e.currentTarget;
        following.current = el.scrollHeight - el.scrollTop - el.clientHeight <= FOLLOW_SLACK;
      }}
    >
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
