// Test helper: one JSON-RPC request to an MCP handler, as a stateless client would send it. A 2025-era
// request is a bare JSON-RPC call; a 2026-07-28 one carries its version, client and capabilities in
// `_meta` and mirrors its method (and tool or resource name) in headers, with no session (INT-01).
export const MODERN = "2026-07-28";

export async function rpc(handler: (req: Request) => Promise<Response>, method: string, params: Record<string, unknown>, key: string | null = "test-key-123456", version = "2025-06-18") {
  const modern = version >= MODERN;
  const name = method === "tools/call" ? params.name : method === "resources/read" ? params.uri : undefined;
  const meta = { "io.modelcontextprotocol/protocolVersion": version, "io.modelcontextprotocol/clientCapabilities": {}, "io.modelcontextprotocol/clientInfo": { name: "ossuary-test", version: "0.0.0" } };
  const res = await handler(
    new Request("http://localhost/api/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": version,
        ...(modern ? { "mcp-method": method, ...(typeof name === "string" ? { "mcp-name": name } : {}) } : {}),
        ...(key ? { authorization: `Bearer ${key}` } : {}),
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: modern ? { ...params, _meta: meta } : params }),
    }),
  );
  const text = await res.text();
  // A 2025-era answer comes as one server-sent event; its data line is the JSON-RPC message.
  const json = res.headers.get("content-type")?.startsWith("text/event-stream") ? (text.split("\n").filter((l) => l.startsWith("data: ")).at(-1)?.slice(6) ?? "") : text;
  let body: { result?: { structuredContent?: Record<string, unknown>; isError?: boolean; content?: { text: string }[]; tools?: { name: string }[]; resources?: { uri: string }[]; contents?: { text: string }[] }; error?: { code: number; message: string; data?: unknown } } = {};
  try {
    body = JSON.parse(json);
  } catch {
    /* not JSON */
  }
  return { status: res.status, headers: res.headers, text, body };
}

export const callTool = (handler: (req: Request) => Promise<Response>, name: string, args: unknown, key?: string | null, version?: string) =>
  rpc(handler, "tools/call", { name, arguments: args }, key, version);
