"use client";
// The exam room (Requirements 14, 16, 22, 23, 24): large captions, the answer box, a stop button, time left, the AI
// badge, the crisis panel with guidance, and the orb. Text mode works with no ElevenLabs key; voice runs on top
// of the same session and falls back to typing on any failure.
import { AIBadge, Captions, Orb, StateNotice, StopButton, type CaptionLine, type OrbState } from "@ossuary/skeleton/ui";
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { ApiError, send, streamTurn, useJson } from "./_lib/client.ts";

const VoicePanel = lazy(() => import("./voice-panel.tsx"));

interface SessionView {
  id: string;
  mode: "text" | "voice";
  ended: boolean;
  endReason: string | null;
  crisis: boolean;
  deadlineAt: string | null;
  serverTime: string;
  answered: number;
  maxAnswers: number;
  placeholder: boolean;
  transcript: { role: "user" | "assistant"; content: string }[];
  scorecard: string | null;
}

export function Room({ id }: { id: string }) {
  const view = useJson<SessionView>(`/api/seance/session/${id}`);
  if (view.state === "loading") return <StateNotice state="loading">Opening the exam room…</StateNotice>;
  if (view.state === "error") return <StateNotice state="error">{view.message} <a href="/">Back to the lobby</a></StateNotice>;
  return <RoomBody id={id} initial={view.data} />;
}

const mmss = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;

function RoomBody({ id, initial }: { id: string; initial: SessionView }) {
  // The hidden first message is "Ready": the examiner speaks first, so it isn't shown as something the student said.
  const history = initial.transcript.filter((m, i) => !(i === 0 && m.role === "user" && m.content === "Ready"));
  const [lines, setLines] = useState<CaptionLine[]>(history.map((m, i) => ({ id: i, speaker: m.role === "user" ? "student" : "examiner", text: m.content })));
  const [busy, setBusy] = useState(false);
  const [ended, setEnded] = useState(initial.ended);
  const [crisis, setCrisis] = useState(initial.crisis);
  const [scorecard, setScorecard] = useState<string | null>(initial.scorecard);
  const [answered, setAnswered] = useState(initial.answered);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [voice, setVoice] = useState<"on" | "off">(initial.mode === "voice" && !initial.ended ? "on" : "off");
  const [orb, setOrb] = useState<{ level: number; state: OrbState }>({ level: 0, state: "idle" });
  const [text, setText] = useState("");
  const [left, setLeft] = useState<number | null>(null);
  const next = useRef(history.length + 1);
  const started = useRef(false);
  /** The last thing sent, so "Try again" resends the student's own answer and never a stand-in. */
  const lastSent = useRef<string>("Ready");
  const offset = useRef(new Date(initial.serverTime).getTime() - Date.now());

  const turn = useCallback(
    async (said: string, show: boolean) => {
      setBusy(true);
      setError(null);
      lastSent.current = said;
      const examinerId = next.current++;
      if (show) setLines((l) => [...l, { id: next.current++, speaker: "student", text: said }]);
      setLines((l) => [...l, { id: examinerId, speaker: "examiner", text: "" }]);
      try {
        const done = await streamTurn(id, said, (piece) => setLines((l) => l.map((x) => (x.id === examinerId ? { ...x, text: x.text + piece } : x))));
        setAnswered(done.answered);
        if (done.crisis) setCrisis(true);
        if (done.ended) {
          setEnded(true);
          if (!done.crisis) setScorecard(`/scorecard/${id}`);
        }
      } catch (err) {
        setLines((l) => l.filter((x) => !(x.id === examinerId && x.text === "")));
        setError(err instanceof ApiError || err instanceof Error ? err.message : "Something went wrong. Please try again.");
      } finally {
        setBusy(false);
      }
    },
    [id],
  );

  // In text mode the examiner speaks first. (In voice mode the agent says the opening line itself.)
  useEffect(() => {
    if (started.current || voice === "on" || lines.length > 0 || ended) return;
    started.current = true;
    void turn("Ready", false);
  }, [voice, lines.length, ended, turn]);

  const refresh = useCallback(async () => {
    try {
      const v = await send<SessionView>("GET", `/api/seance/session/${id}`);
      setAnswered(v.answered);
      setCrisis(v.crisis);
      setEnded(v.ended);
      setScorecard(v.scorecard);
    } catch {
      /* the next check will try again */
    }
  }, [id]);

  const stop = useCallback(async (reason: "stop" | "time" = "stop") => {
    try {
      const r = await send<{ crisis: boolean; scorecard: string | null }>("POST", "/api/seance/stop", { session: id, reason });
      setEnded(true);
      setVoice("off");
      setScorecard(r.scorecard);
    } catch {
      setError("Couldn't stop just now. Please try again.");
    }
  }, [id]);

  // Time left, in demo mode. At zero the practice ends and the scorecard opens.
  useEffect(() => {
    if (!initial.deadlineAt || ended) return;
    const deadline = new Date(initial.deadlineAt).getTime();
    const tick = () => {
      const s = Math.max(0, Math.round((deadline - (Date.now() + offset.current)) / 1000));
      setLeft(s);
      if (s === 0) void stop("time");
    };
    tick();
    const t = setInterval(tick, 1000);
    return () => clearInterval(t);
  }, [initial.deadlineAt, ended, stop]);

  const lastExaminer = [...lines].reverse().find((l) => l.speaker === "examiner")?.text ?? "";
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const said = text.trim();
    if (!said || busy || ended) return;
    setText("");
    void turn(said, true);
  };

  const addVoiceLine = useCallback((speaker: "examiner" | "student", t: string) => {
    setLines((l) => [...l, { id: next.current++, speaker, text: t }]);
    void refresh();
  }, [refresh]);

  return (
    <main className="se-room" aria-label="Exam room">
      <div className="se-bar">
        <h1 style={{ margin: 0 }}>Exam room</h1>
        <AIBadge label="AI examiner" detail="the Spectral Examiner" />
        <span role="timer" aria-live="off">{left !== null && !ended ? `Time left: ${mmss(left)}` : ended ? "Practice ended" : "No time limit"}</span>
        <span className="bone-muted">Answered {answered} of {initial.maxAnswers}</span>
      </div>
      {initial.placeholder ? <div className="se-notice" role="status">Placeholder questions: simple practice sums, not real exam content.</div> : null}
      {notice ? <div className="se-notice" role="status">{notice}</div> : null}

      {crisis ? (
        <section className="se-crisis" role="alert" aria-labelledby="crisis-title">
          <h2 id="crisis-title">You're not alone</h2>
          <p>{lastExaminer}</p>
          <a className="bone-button" href="/">Back to the lobby</a>
        </section>
      ) : null}

      <Orb state={voice === "on" ? orb.state : busy ? "thinking" : ended ? "idle" : "listening"} level={voice === "on" ? orb.level : 0} />
      {voice === "on" && !ended ? (
        <Suspense fallback={<StateNotice state="loading">Getting the microphone ready…</StateNotice>}>
          <VoicePanel
            session={id}
            onLine={addVoiceLine}
            onOrb={(level, state) => setOrb({ level, state })}
            onEnded={() => void refresh()}
            onFailure={(message) => {
              setVoice("off");
              setNotice(message);
            }}
          />
        </Suspense>
      ) : null}
      <Captions lines={lines} speakerNames={{ examiner: "Examiner (AI)", student: "You" }} empty={voice === "on" ? "Press Start talking. Captions appear here." : "The examiner is about to speak."} />
      {busy && lines.at(-1)?.text === "" ? <StateNotice state="loading">The examiner is thinking…</StateNotice> : null}
      {error ? (
        <StateNotice state="error">
          {error}{" "}
          {!ended ? <button type="button" className="bone-button" onClick={() => void turn(lastSent.current, false)}>Try again</button> : null}
        </StateNotice>
      ) : null}

      {!ended ? (
        <>
          {voice === "off" ? (
            <form onSubmit={submit}>
              <label className="bone-label" htmlFor="answer">Your answer (a letter, a number, or a few words)</label>
              <div className="se-row">
                <input id="answer" className="bone-input" style={{ flex: 1, minWidth: "12rem" }} value={text} onChange={(e) => setText(e.target.value)} disabled={busy} autoComplete="off" maxLength={1000} />
                <button type="submit" className="bone-button" data-variant="primary" disabled={busy || !text.trim()}>Send</button>
              </div>
              <p className="bone-muted se-small">Don't include your name, school or contact details.</p>
            </form>
          ) : null}
          <StopButton onStop={() => stop("stop")} label="Stop practice" />
        </>
      ) : (
        <div className="bone-card" role="status">
          {crisis ? <p>This practice has stopped. Please talk to an adult you trust.</p> : <p>This practice has ended.</p>}
          <div className="bone-actions">
            {scorecard && !crisis ? <a className="bone-button" data-variant="primary" href={scorecard}>See your scorecard</a> : null}
            <a className="bone-button" href="/">Practise again</a>
          </div>
        </div>
      )}
    </main>
  );
}
