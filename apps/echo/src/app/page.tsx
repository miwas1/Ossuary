import { AIBadge } from "@ossuary/skeleton/ui";

export default function Home() {
  return (
    <main>
      <h1>Echo</h1>
      <p>
        Echo is the skeleton&apos;s test app (GEN-A1-R1). It writes one-sentence epitaphs <AIBadge detail="epitaphs are written by a model" /> and has a separate model judge them.
      </p>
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
