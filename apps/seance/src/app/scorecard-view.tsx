"use client";
// The scorecard (Requirements 21, 24): mastery per topic with the number as text, every missed question with the
// key, the worked explanation and a citation chip for its syllabus topic, three topics to study next, and a
// one-click "was this fair?". The numbers come from code; the advice sentences are labelled as AI-written.
import { AIBadge, Citations, FeedbackControl, StateNotice } from "@ossuary/skeleton/ui";
import { useCallback, useEffect, useState } from "react";
import { ApiError, send } from "./_lib/client.ts";

interface Cited {
  code: string;
  name: string;
  sourceUrl: string;
}
interface Card {
  answered: number;
  correct: number;
  unmarked: number;
  topics: (Cited & { attempts: number; correct: number; percent: number })[];
  missed: (Cited & { questionId: string; question: string; yourAnswer: string; correctAnswer: string; explanation: string; note?: string })[];
  studyNext: (Cited & { why?: string })[];
  placeholder: boolean;
  advice: boolean;
}

type State = { kind: "loading" } | { kind: "ready"; card: Card } | { kind: "partial"; card: Card; message: string } | { kind: "none"; message: string } | { kind: "error"; message: string };

export function ScorecardView({ id }: { id: string }) {
  const [state, setState] = useState<State>({ kind: "loading" });
  const [confirming, setConfirming] = useState(false);
  const load = useCallback(async () => {
    setState({ kind: "loading" });
    try {
      const r = await send<{ card: Card }>("GET", `/api/seance/scorecard/${id}`);
      setState({ kind: "ready", card: r.card });
    } catch (err) {
      if (err instanceof ApiError && err.status === 503 && (err.body as { card?: Card }).card) setState({ kind: "partial", card: (err.body as { card: Card }).card, message: err.message });
      else if (err instanceof ApiError && (err.status === 409 || err.status === 404)) setState({ kind: "none", message: err.status === 404 ? "We can't find that scorecard. It may have expired: scorecards are kept for 7 days." : err.message });
      else setState({ kind: "error", message: err instanceof Error ? err.message : "The scorecard didn't load." });
    }
  }, [id]);
  useEffect(() => {
    void load();
  }, [load]);

  if (state.kind === "loading") return <StateNotice state="loading">Marking up your scorecard…</StateNotice>;
  if (state.kind === "none") return <main><h1>Scorecard</h1><StateNotice state="empty">{state.message}</StateNotice><p><a href="/">Back to the lobby</a></p></main>;
  if (state.kind === "error") return <main><h1>Scorecard</h1><StateNotice state="error">{state.message} <button type="button" className="bone-button" onClick={() => void load()}>Try again</button></StateNotice></main>;
  const { card } = state;

  return (
    <main>
      <h1>Your scorecard</h1>
      {card.placeholder ? <div className="se-notice" role="status">Placeholder questions: this is a sample built on simple practice sums.</div> : null}
      {state.kind === "partial" ? (
        <div className="se-notice" role="alert">
          {state.message} <button type="button" className="bone-button" onClick={() => void load()}>Try again</button>
        </div>
      ) : null}
      <p className="bone-metric" aria-label={`${card.correct} correct out of ${card.answered}`}>{card.correct} of {card.answered} correct</p>
      {card.unmarked ? <p className="bone-muted">{card.unmarked} answer{card.unmarked === 1 ? "" : "s"} couldn't be marked and {card.unmarked === 1 ? "is" : "are"} listed below.</p> : null}

      <section className="bone-card" aria-labelledby="mastery">
        <h2 id="mastery">Mastery by topic</h2>
        {card.topics.length === 0 ? <StateNotice state="empty">No topic was marked in this practice.</StateNotice> : (
          <ul className="se-bars">
            {card.topics.map((t) => (
              <li key={t.code} className="se-meter">
                <span>{t.name}</span>
                <span className="se-meter-track" aria-hidden="true"><span className="se-meter-fill" style={{ width: `${t.percent}%` }} /></span>
                <strong>{t.percent}% ({t.correct}/{t.attempts})</strong>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="missed">
        <h2 id="missed">Questions to learn from</h2>
        {card.missed.length === 0 ? <StateNotice state="empty">You didn't miss any question. Well done.</StateNotice> : card.missed.map((m) => (
          <article key={m.questionId} className="se-missed">
            <p><strong>{m.question}</strong></p>
            <p>Your answer: <span>{m.yourAnswer || "(no readable answer)"}</span></p>
            <p>Correct answer: <span className="se-key">{m.correctAnswer}</span></p>
            <p>{m.explanation}</p>
            {m.note ? <p><AIBadge label="AI advice" /> {m.note}</p> : null}
            <a className="se-chip" href={m.sourceUrl} rel="noreferrer">Syllabus: {m.code} · {m.name}</a>
          </article>
        ))}
      </section>

      <section className="bone-card" aria-labelledby="next">
        <h2 id="next">Study these next</h2>
        <ol>
          {card.studyNext.map((t) => (
            <li key={t.code}>
              <a href={t.sourceUrl} rel="noreferrer">{t.name}</a> <span className="bone-muted">({t.code})</span>
              {t.why ? <> <AIBadge label="AI advice" /> {t.why}</> : null}
            </li>
          ))}
        </ol>
      </section>

      <Citations
        title="Where each topic comes from"
        items={[...new Map([...card.missed, ...card.studyNext, ...card.topics].map((t) => [t.code, { id: t.code, label: `${t.code} · ${t.name}`, href: t.sourceUrl }])).values()]}
      />

      <FeedbackControl question="Was this scorecard fair?" onFeedback={async (rating) => { await send("POST", "/api/seance/fair", { session: id, fair: rating === 1 }).catch(() => undefined); }} />
      <p className="bone-actions"><a className="bone-button" href="/">Practise again</a></p>
      <p className="bone-muted se-small">
        Scores come from the marking rules in the app. The AI only wrote the advice sentences. Delete this practice and its scorecard any time:{" "}
        {confirming ? (
          <span role="group" aria-label="Confirm deleting this practice">
            <span>This can't be undone. </span>
            <button type="button" className="bone-button" data-variant="danger" onClick={async () => { await send("DELETE", `/api/seance/session/${id}`).catch(() => undefined); window.location.href = "/"; }}>Yes, delete it</button>{" "}
            <button type="button" className="bone-button" onClick={() => setConfirming(false)}>Keep it</button>
          </span>
        ) : (
          <button type="button" className="bone-button" onClick={() => setConfirming(true)}>Delete my practice</button>
        )}
      </p>
    </main>
  );
}
