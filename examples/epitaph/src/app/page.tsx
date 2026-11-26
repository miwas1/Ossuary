import { TaskScreen } from "@ossuary/skeleton/ui";

// The first screen: type, start, watch the result arrive, approve or undo an action, stop, and rate it.
export default function Home() {
  return (
    <main style={{ maxWidth: "42rem", margin: "0 auto", padding: "1.5rem 1rem" }}>
      <h1>Epitaph</h1>
      <p className="bone-muted">Epitaph is an app that writes a short, funny epitaph for a retired piece of software.</p>
      <TaskScreen field="subject" label="What should it be about?" submit="Write it" textPath="candidate" verdictPath="verdict" />
      <p className="bone-muted">
        <a href="/bones">Quality, cost and safety</a>
      </p>
    </main>
  );
}
