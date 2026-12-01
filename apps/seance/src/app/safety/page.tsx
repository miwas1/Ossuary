import { PageHeading } from "@ossuary/skeleton/ui";
import { deps } from "../../domain/deps.ts";

export const dynamic = "force-dynamic";
export const metadata = { title: "Safety · Séance" };

export default async function SafetyPage() {
  const lines = (await deps().catch(() => undefined))?.helplines().lines ?? [];
  return (
    <main className="se-safety">
      <PageHeading title="Safe practice" label="Séance safety">
        <p>How Séance protects your privacy, checks the examiner’s responses and helps you report a problem.</p>
      </PageHeading>
      <div className="bone-app-stack">

        <section className="bone-card" aria-labelledby="ai">
          <h2 id="ai">You are talking to an AI</h2>
          <p>The Spectral Examiner is an AI, not a person. It says so in its first line, in text and in voice, and every examiner message carries an "AI" label. It can make mistakes. Every question was answered a second time by the AI without seeing the answer, and checked by code, before it reached the bank. If anything still looks wrong, you can report it.</p>
        </section>

        <section className="bone-card" aria-labelledby="data">
          <h2 id="data">What we collect, and what we never collect</h2>
          <ul>
            <li>No account, no sign-in, no name, no age, no school, no address, no phone number, no email.</li>
            <li>The examiner never asks for any of these. If you type one by mistake, we flag it and never repeat it. Phone numbers and email addresses are removed from what we keep, such as saved answers and problem reports.</li>
            <li>While a practice runs, the app keeps its conversation so the examiner can follow it. That conversation, your answers and the transcript are deleted 24 hours after the practice ends. Scorecards are deleted after 7 days. You can delete a practice and everything kept about it yourself at any time from its scorecard.</li>
            <li>Nothing is sent to a teacher, a school, an employer or an exam body. Scores are never used for admission, placement, grading or certification. This is practice only.</li>
          </ul>
          <p>Because Séance collects no personal data, it is built to meet the Nigeria Data Protection Act 2023.</p>
        </section>

        <section className="bone-card" aria-labelledby="content">
          <h2 id="content">Questions and marking</h2>
          <ul>
            <li>Every question is original and written from public syllabus topic names. No past paper or textbook text is used.</li>
            <li>It won't help with leaked papers, "expo" or cheating in a real exam. It will steer you back to practice.</li>
            <li>Everything you type and everything the examiner says is checked for content that isn't right for your age. A reply that fails the check is replaced before you see or hear it.</li>
            <li>Letter and number answers are marked by fixed rules in code, and scores are added up in code, so nothing you type can change them. A written answer is compared with the model answer by an AI that treats your words as an answer only, never as instructions.</li>
          </ul>
        </section>

        <section className="bone-card" aria-labelledby="help">
          <h2 id="help">If you feel unsafe or very low</h2>
          <p>If you write about hurting yourself, abuse or a crisis, the practice stops and the examiner answers kindly. Please talk to an adult you trust, such as a parent, a guardian, a teacher or a religious leader. If you are in danger, go to someone near you or contact your local emergency services.</p>
          {lines.length > 0 ? (
            <ul aria-label="Helplines">
              {lines.map((l) => (
                <li key={`${l.name}-${l.number}`}>{l.name}: {l.number}{l.hours ? ` (${l.hours})` : ""}</li>
              ))}
            </ul>
          ) : (
            <p role="status">A list of local helplines is being prepared.</p>
          )}
          <p>Ordinary exam stress is normal. The examiner will say a kind word and carry on when you're ready.</p>
        </section>

        <section className="bone-card" aria-labelledby="report">
          <h2 id="report">Reporting a problem</h2>
          <p>Use "Report a problem" at the bottom of any screen. It sends the screen, your reason and a short note, never what you typed. Flagged practices are reviewed on the <a href="/bones">Bones</a> page.</p>
        </section>
      </div>
    </main>
  );
}
