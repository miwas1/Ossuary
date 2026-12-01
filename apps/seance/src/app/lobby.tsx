"use client";
// The Lobby (Requirements 10, 19, 24): the AI notice, the safe-use note, exam, subject, topics or "surprise me",
// how to practise, the sessions left today and the seeded sample scorecard.
import { AppIcon, StateNotice } from "@ossuary/skeleton/ui";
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
  if (lobby.state !== "ready") {
    return (
      <div className="bone-card">
        <h2 id="setup-heading">Set up your practice</h2>
        {lobby.state === "loading" ? <StateNotice state="loading">Getting the examiner ready…</StateNotice> : <StateNotice state="error">{lobby.message} <button type="button" className="bone-button" onClick={lobby.reload}>Try again</button></StateNotice>}
      </div>
    );
  }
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
    <>
      <form className="bone-card se-setup" onSubmit={start}>
        <header className="se-section-heading">
          <h2 id="setup-heading">Set up your practice</h2>
          <p className="bone-muted">Choose an exam, a subject and how you’d like to answer.</p>
        </header>
        {data.placeholder ? <p className="se-notice" role="status">This workspace is using simple placeholder questions.</p> : null}
        <div className="se-select-grid">
          <fieldset className="se-fieldset">
            <legend>Exam</legend>
            <div className="se-options">
              {data.exams.map((entry) => (
                <label key={entry.exam} className="se-option">
                  <input type="radio" name="exam" value={entry.exam} checked={exam === entry.exam} onChange={() => {
                    setExam(entry.exam);
                    setPicked([]);
                    const first = entry.subjects[0]?.subject;
                    if (first && !entry.subjects.some((item) => item.subject === subject)) setSubject(first);
                  }} />
                  {EXAM_NAMES[entry.exam]}
                </label>
              ))}
            </div>
          </fieldset>
          <fieldset className="se-fieldset">
            <legend>Subject</legend>
            <div className="se-options">
              {subjects.map((entry) => (
                <label key={entry.subject} className="se-option">
                  <input type="radio" name="subject" value={entry.subject} checked={subject === entry.subject} onChange={() => { setSubject(entry.subject); setPicked([]); }} />
                  {SUBJECT_NAMES[entry.subject]}
                </label>
              ))}
            </div>
          </fieldset>
        </div>
        <fieldset className="se-fieldset">
          <legend>Topics</legend>
          <p className="bone-muted se-small">Choose topics to focus on or leave the selection on a surprise mix.</p>
          <div className="se-chips">
            <button type="button" className="se-chip" aria-pressed={picked.length === 0} onClick={() => setPicked([])}>Surprise mix</button>
            {topics.map((topic) => (
              <label key={topic.code} className="se-chip">
                <input type="checkbox" checked={picked.includes(topic.code)} onChange={(event) => setPicked(event.target.checked ? [...picked, topic.code] : picked.filter((code) => code !== topic.code))} />
                {topic.name}
              </label>
            ))}
          </div>
        </fieldset>
        <fieldset className="se-fieldset">
          <legend>Answer mode</legend>
          <div className="se-options se-modes">
            <label className="se-option">
              <input type="radio" name="mode" checked={mode === "text"} onChange={() => setMode("text")} />
              <AppIcon name="keyboard" />
              <span><strong>Type</strong><small>Use your keyboard</small></span>
            </label>
            <label className="se-option">
              <input type="radio" name="mode" checked={mode === "voice"} disabled={!voice.available} onChange={() => setMode("voice")} />
              <AppIcon name="mic" />
              <span><strong>Talk</strong><small>{voice.available ? "Use your microphone" : "Voice unavailable here"}</small></span>
            </label>
          </div>
          {mode === "voice" ? <p className="bone-muted se-small">You can switch to typing at any point.</p> : null}
        </fieldset>
        <div className="se-start">
          <button type="submit" className="bone-button" data-variant="primary" disabled={busy || out || !subjects.length}>{busy ? "Starting…" : "Start practice"}</button>
          {data.sessionsLeft !== null ? (
            <span className="bone-muted se-small" role="status">
              {out ? "You’ve used today’s practice sessions. Come back tomorrow." : `${data.sessionsLeft} of ${data.cap} sessions left today · Up to ${Math.round((data.sessionSeconds ?? 300) / 60)} min each`}
            </span>
          ) : null}
        </div>
        {error ? <StateNotice state="error">{error}</StateNotice> : null}
      </form>

      <aside className="se-lobby-aside bone-app-stack" aria-label="About practice">
        {data.seededScorecard ? (
          <section className="bone-card se-sample" aria-labelledby="sample">
            <span className="bone-icon-tile"><AppIcon name="chart" /></span>
            <h2 id="sample">Sample scorecard</h2>
            <p className="bone-muted">See your results by topic, worked answers for missed questions and what to study next.</p>
            <a className="bone-button" href={`/scorecard/${data.seededScorecard}`}>View sample scorecard</a>
          </section>
        ) : null}
        <section className="bone-card" aria-labelledby="safe-use">
          <span className="bone-icon-tile"><AppIcon name="shield" /></span>
          <h2 id="safe-use">Practise safely</h2>
          <ul className="se-safety-list bone-muted">
            <li>Practice scores stay private and never count toward an exam.</li>
            <li>Keep your name, school, phone number and address private.</li>
            <li>If something upsets you, stop and talk to an adult you trust.</li>
          </ul>
          <a href="/safety">How Séance keeps practice safe</a>
        </section>
      </aside>
    </>
  );
}
