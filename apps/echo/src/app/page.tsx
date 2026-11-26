import { TaskScreen } from "@ossuary/skeleton/ui";

export default function Home() {
  return (
    <main style={{ maxWidth: "42rem", margin: "0 auto", padding: "1.5rem 1rem" }}>
      <h1>Echo</h1>
      <p className="bone-muted">Echo is the skeleton&apos;s test app. It writes a one-sentence epitaph and has a second model judge it.</p>
      <TaskScreen field="topic" label="Who or what is the epitaph for?" submit="Write it" textPath="candidate" verdictPath="verdict" />
      <ul>
        <li>
          <a href="/kit">/kit</a>: every UI kit component in both costumes
        </li>
        <li>
          <a href="/bones">/bones</a>: quality, cost, latency and safety
        </li>
        <li>
          <a href="/api/health">/api/health</a>: health check
        </li>
        <li>
          <code>/api/mcp</code>: the MCP server (Streamable HTTP, bearer key from <code>OSSUARY_MCP_KEY</code>)
        </li>
      </ul>
    </main>
  );
}
