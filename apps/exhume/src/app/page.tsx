import { TaskScreen } from "@ossuary/skeleton/ui";

// The first screen: type, start, watch the result arrive, approve or undo an action, stop, and rate it.
export default function Home() {
  return (
    <main style={{ maxWidth: "42rem", margin: "0 auto", padding: "1.5rem 1rem" }}>
      <h1>Exhume</h1>
      <p className="bone-muted">Exhume is an app that compares messy supplier quotes and shows one landed-cost comparison in naira, with a citation on every figure.</p>
      <TaskScreen field="text" label="Paste the document" submit="Read it" multiline maxLength={20000} />
      <p className="bone-muted">
        <a href="/bones">Quality, cost and safety</a>
      </p>
    </main>
  );
}
