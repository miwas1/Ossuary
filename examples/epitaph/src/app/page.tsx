import { AIBadge } from "@ossuary/skeleton/ui";

export default function Home() {
  return (
    <main>
      <h1>Epitaph</h1>
      <p>
        Epitaph is an app that writes a short, funny epitaph for a retired piece of software. <AIBadge detail="written by a model" />
      </p>
      <ul>
        <li>
          <a href="/bones">/bones</a>: quality, cost, latency and safety
        </li>
        <li>
          <a href="/api/health">/api/health</a>: health check
        </li>
        <li>
          <code>/api/mcp</code>: the MCP server (bearer key from <code>OSSUARY_MCP_KEY</code>)
        </li>
      </ul>
    </main>
  );
}
