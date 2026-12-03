"use client";
// The exam room (Requirements 14, 16, 22, 23, 24): large captions, the answer box, a stop button, time left, the AI
// badge, the crisis panel with guidance, and the orb. Text mode works with no ElevenLabs key; voice runs on top
// of the same session and falls back to typing on any failure.
import { AIBadge, AppIcon, Captions, Orb, PageHeading, StateNotice, StopButton, type CaptionLine, type OrbState } from "@ossuary/skeleton/ui";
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
  const [stopError, setStopError] = useState(false);
  const [stopAttempt, setStopAttempt] = useState(0);
  const [text, setText] = useState("");
  const [left, setLeft] = useState<number | null>(null);
  const next = useRef(history.length + 1);
  const started = useRef(false);
  /** The last thing sent, so "Try again" resends the student's own answer and never a stand-in. */
  const lastSent = useRef<{ text: string; requestId: string } | null>(null);
  const offset = useRef(new Date(initial.serverTime).getTime() - Date.now());

  const turn = useCallback(
    async (said: string, show: boolean, requestId = crypto.randomUUID()) => {
      setBusy(true);
      setError(null);
      lastSent.current = { text: said, requestId };
      const examinerId = next.current++;
      if (show) setLines((l) => [...l, { id: next.current++, speaker: "student", text: said }]);
      setLines((l) => [...l, { id: examinerId, speaker: "examiner", text: "" }]);
      try {
        const done = await streamTurn(id, said, requestId, (piece) => setLines((l) => l.map((x) => (x.id === examinerId ? { ...x, text: x.text + piece } : x))));
        setAnswered(done.answered);
        if (done.crisis) setCrisis(true);
        if (done.ended) {
          setEnded(true);
          if (!done.crisis) setScorecard(`/scorecard/${id}`);
        }
      } catch (err) {
        setLines((l) => l.filter((x) => x.id !== examinerId));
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
    setStopError(false);
    try {
      const r = await send<{ crisis: boolean; scorecard: string | null }>("POST", "/api/seance/stop", { session: id, reason });
      setEnded(true);
      setCrisis(r.crisis);
      setVoice("off");
      setScorecard(r.scorecard);
    } catch {
      setStopAttempt((count) => count + 1);
      setStopError(true);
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
    <main className="se-room">
      <PageHeading
        title="Exam room"
        label="Practice session"
        actions={ended ? <a className="bone-button" href="/#practice">New practice</a> : <StopButton key={stopAttempt} onStop={() => stop("stop")} label="Stop practice" />}
      >
        <p>Practise with the Spectral Examiner. Your answers stay private.</p>
      </PageHeading>
      <div className="bone-app-stack">
        {initial.placeholder ? <p className="se-notice" role="status">This workspace is using simple placeholder questions.</p> : null}
        {notice ? <p className="se-notice" role="status">{notice}</p> : null}
        {stopError ? <StateNotice state="error">Couldn’t stop just now. Please try again.</StateNotice> : null}
        {crisis ? (
          <section className="se-crisis" role="alert" aria-labelledby="crisis-title">
            <h2 id="crisis-title">You're not alone</h2>
            <p>{lastExaminer}</p>
            <a className="bone-button" href="/">Back to the lobby</a>
          </section>
        ) : null}
        {ended && !crisis ? (
          <section className="bone-card" aria-labelledby="practice-ended">
            <h2 id="practice-ended">Practice complete</h2>
            {scorecard ? <a className="bone-button" data-variant="primary" href={scorecard}><AppIcon name="chart" /> See your scorecard</a> : <p className="bone-muted">There’s no scorecard for this session.</p>}
          </section>
        ) : null}
        <div className="se-room-grid">
          <section className="bone-card bone-app-stack" aria-labelledby="transcript">
            <header className="se-room-header">
              <h2 id="transcript">Practice transcript</h2>
              <AIBadge label="AI examiner" detail="the Spectral Examiner" />
            </header>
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
            <Captions lines={lines} speakerNames={{ examiner: "Examiner (AI)", student: "You" }} empty={voice === "on" ? "Press Start talking to begin. Captions will appear here." : ended ? "There are no messages in this session." : "The examiner is about to speak."} />
            {busy && lines.at(-1)?.text === "" ? <StateNotice state="loading">The examiner is thinking…</StateNotice> : null}
            {error ? (
              <StateNotice state="error">
                {error}
                {!ended && !busy ? <button type="button" className="bone-button" onClick={() => {
                  const retry = lastSent.current;
                  if (retry) void turn(retry.text, false, retry.requestId);
                }}>Try again</button> : null}
              </StateNotice>
            ) : null}
            {!ended && voice === "off" ? (
              <form onSubmit={submit}>
                <label className="bone-label" htmlFor="answer">Your answer</label>
                <div className="se-row">
                  <input id="answer" className="bone-input" value={text} onChange={(event) => setText(event.target.value)} disabled={busy} autoComplete="off" maxLength={1000} aria-describedby="answer-hint" />
                  <button type="submit" className="bone-button" data-variant="primary" disabled={busy || !text.trim()}>Send answer</button>
                </div>
                <p id="answer-hint" className="bone-muted se-small">Enter a letter, number or a few words. Leave out personal details.</p>
              </form>
            ) : null}
          </section>

          <aside className="bone-card se-session" aria-labelledby="session-progress">
            <h2 id="session-progress">Session progress</h2>
            <p className="se-time" role="timer" aria-live="off"><AppIcon name="clock" />{left !== null && !ended ? `Time left ${mmss(left)}` : ended ? "Practice ended" : initial.deadlineAt ? "Timer starting" : "No time limit"}</p>
            <progress max={initial.maxAnswers} value={answered} aria-label="Questions answered" />
            <p className="bone-muted se-small">{answered} of {initial.maxAnswers} answered</p>
            {!ended ? <Orb state={voice === "on" ? orb.state : busy ? "thinking" : "listening"} level={voice === "on" ? orb.level : 0} /> : null}
          </aside>
        </div>
      </div>
    </main>
  );
}
