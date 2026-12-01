import { AIBadge, AppIcon } from "@ossuary/skeleton/ui";
import { Lobby } from "./lobby.tsx";

export const metadata = { title: "Practise · Séance" };

export default function Home() {
  return (
    <main className="se-home">
      <header className="se-hero">
        <div className="se-hero-art" aria-hidden="true" />
        <div className="se-hero-copy">
          <p className="bone-kicker">WAEC &amp; JAMB practice</p>
          <h1>Find your <em>exam rhythm.</em></h1>
          <p>Practise Mathematics or Biology with the Spectral Examiner. Answer by voice or text and get a scorecard linked to your syllabus.</p>
          <div className="se-row">
            <a className="bone-button" data-variant="primary" href="#practice">Set up practice</a>
            <AIBadge label="AI examiner" detail="You practise with the Spectral Examiner, which is an AI" />
          </div>
        </div>
        <div className="se-hero-meta">
          <span><AppIcon name="keyboard" /> Voice or text</span>
          <span><AppIcon name="chart" /> Syllabus-linked feedback</span>
          <span><AppIcon name="shield" /> Private practice</span>
        </div>
      </header>

      <section id="practice" className="se-lobby" aria-labelledby="setup-heading">
        <Lobby />
      </section>
    </main>
  );
}
