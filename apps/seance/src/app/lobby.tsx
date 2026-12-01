"use client";
// The Lobby (Requirements 10, 19, 24): the AI notice, the safe-use note, exam, subject, topics or "surprise me",
// how to practise, the sessions left today and the seeded sample scorecard.
import { AIBadge, StateNotice } from "@ossuary/skeleton/ui";
import { useState } from "react";
import { send, useJson } from "./_lib/client.ts";
import { useVoiceAvailability } from "./voice-availability.ts";

interface LobbyData {
  demo: boolean;
  cap: number;
  sessionsLeft: number | null;
  sessionSeconds: number | null;
  placeholder: boolean;
  seededScorecard: string | null;
  exams: { exam: "waec" | "jamb"; subjects: { subject: "mathematics" | "biology"; topics: { code: string; name: string }[] }[] }[];
}

const EXAM_NAMES = { waec: "WAEC (SSCE)", jamb: "JAMB (UTME)" } as const;
const SUBJECT_NAMES = { mathematics: "Mathematics", biology: "Biology" } as const;

export function Lobby() {
  const lobby = useJson<LobbyData>("/api/seance/lobby");
  if (lobby.state === "loading") return <StateNotice state="loading">Getting the examiner ready…</StateNotice>;
  if (lobby.state === "error") return <StateNotice state="error">{lobby.message} <button type="button" className="bone-button" onClick={lobby.reload}>Try again</button></StateNotice>;
  return <LobbyForm data={lobby.data} />;
}

function LobbyForm({ data }: { data: LobbyData }) {
  const [exam, setExam] = useState<"waec" | "jamb">(data.exams[0]?.exam ?? "waec");
  const subjects = data.exams.find((e) => e.exam === exam)?.subjects ?? [];
  const [subject, setSubject] = useState<"mathematics" | "biology">(subjects[0]?.subject ?? "mathematics");
  const topics = subjects.find((s) => s.subject === subject)?.topics ?? [];
  const [picked, setPicked] = useState<string[]>([]);
  const [mode, setMode] = useState<"text" | "voice">("text");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const voice = useVoiceAvailability();
  const out = data.sessionsLeft === 0;

  const start = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await send<{ session: string }>("POST", "/api/seance/start", { exam, subject, topics: picked.length ? picked : "surprise", mode });
      window.location.assign(`/room/${r.session}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't start. Please try again.");
      setBusy(false);
    }
  };

  return (
    <main>
      <h1>Practise for your exam</h1>
      <section className="se-notice se-intro" aria-labelledby="safe-use">
        <p>
          <AIBadge label="AI examiner" detail="the Spectral Examiner" /> You will practise with the Spectral Examiner, which is an AI, not a person. It asks original WAEC or JAMB practice questions, marks your answers and shows you what to study next.
        </p>
        <h2 id="safe-use" className="se-small-heading">Using this safely</h2>
        <ul className="se-small">
          <li>Practice only: nothing here is shared with anyone, and it never counts for any exam.</li>
          <li>Don't type your name, school, phone number or where you live. The examiner will never ask for them.</li>
          <li>If something upsets you, stop and talk to an adult you trust. <a href="/safety">How we keep practice safe</a>.</li>
        </ul>
      </section>
      {data.placeholder ? <div className="se-notice" role="status">Placeholder questions: this copy uses simple practice sums so it can run with no key. Real questions arrive once the bank is generated.</div> : null}

      <form onSubmit={start}>
        <fieldset className="se-fieldset">
          <legend>Exam</legend>
          <div className="se-row">
            {data.exams.map((e) => (
              <label key={e.exam} className="se-chip" data-on={exam === e.exam}>
                <input type="radio" name="exam" value={e.exam} checked={exam === e.exam} onChange={() => { setExam(e.exam); setPicked([]); const first = e.subjects[0]?.subject; if (first && !e.subjects.some((s) => s.subject === subject)) setSubject(first); }} />
                {EXAM_NAMES[e.exam]}
              </label>
            ))}
          </div>
        </fieldset>
        <fieldset className="se-fieldset">
          <legend>Subject</legend>
          <div className="se-row">
            {subjects.map((s) => (
              <label key={s.subject} className="se-chip" data-on={subject === s.subject}>
                <input type="radio" name="subject" value={s.subject} checked={subject === s.subject} onChange={() => { setSubject(s.subject); setPicked([]); }} />
                {SUBJECT_NAMES[s.subject]}
              </label>
            ))}
          </div>
        </fieldset>
        <fieldset className="se-fieldset">
          <legend>Topics</legend>
          <p className="bone-muted se-small">Pick the topics you want, or leave them all unticked for a surprise mix.</p>
          <ul className="se-chips">
            {topics.map((t) => (
              <li key={t.code}>
                <label className="se-chip" data-on={picked.includes(t.code)}>
                  <input type="checkbox" checked={picked.includes(t.code)} onChange={(e) => setPicked(e.target.checked ? [...picked, t.code] : picked.filter((c) => c !== t.code))} />
                  {t.name}
                </label>
              </li>
            ))}
          </ul>
          <p className="se-small" aria-live="polite">{picked.length ? `${picked.length} topic${picked.length === 1 ? "" : "s"} chosen.` : "Surprise me: a mix of every topic."}</p>
        </fieldset>
        <fieldset className="se-fieldset">
          <legend>How do you want to practise?</legend>
          <div className="se-row">
            <label className="se-chip" data-on={mode === "text"}>
              <input type="radio" name="mode" checked={mode === "text"} onChange={() => setMode("text")} />
              Type
            </label>
            <label className="se-chip" data-on={mode === "voice"}>
              <input type="radio" name="mode" checked={mode === "voice"} disabled={!voice.available} onChange={() => setMode("voice")} />
              Talk{voice.available ? "" : " (not available here)"}
            </label>
          </div>
          {mode === "voice" ? <p className="bone-muted se-small">Talk mode uses your microphone. If it doesn't work you can switch to typing and keep going.</p> : null}
        </fieldset>

        <div className="bone-actions">
          <button type="submit" className="bone-button" data-variant="primary" disabled={busy || out}>{busy ? "Starting…" : "Start practice"}</button>
          {data.sessionsLeft !== null ? <span role="status">{out ? "You've used today's practice sessions. Come back tomorrow, or read your scorecards." : `${data.sessionsLeft} of ${data.cap} practice sessions left today. Each lasts up to ${Math.round((data.sessionSeconds ?? 300) / 60)} minutes.`}</span> : null}
        </div>
        {error ? <StateNotice state="error">{error}</StateNotice> : null}
      </form>

      {data.seededScorecard ? (
        <section className="bone-card" aria-labelledby="sample">
          <h2 id="sample">See what you get</h2>
          <p>A sample scorecard shows the score for each topic, every missed question with its worked answer, and three topics to study next.</p>
          <a className="bone-button" href={`/scorecard/${data.seededScorecard}`}>Open the sample scorecard</a>
        </section>
      ) : null}
    </main>
  );
}
