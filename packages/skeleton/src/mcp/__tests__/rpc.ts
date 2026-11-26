// Test helper: one JSON-RPC request to an MCP handler, as a stateless client would send it.
export async function rpc(handler: (req: Request) => Promise<Response>, method: string, params: unknown, key: string | null = "test-key-123456") {
  const res = await handler(
    new Request("http://localhost/api/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2025-06-18",
        ...(key ? { authorization: `Bearer ${key}` } : {}),
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    }),
  );
  const text = await res.text();
  let body: { result?: { structuredContent?: Record<string, unknown>; isError?: boolean; content?: { text: string }[]; tools?: { name: string }[]; resources?: { uri: string }[]; contents?: { text: string }[] }; error?: { message: string } } = {};
  try {
    body = JSON.parse(text);
  } catch {
    /* not JSON */
  }
  return { status: res.status, headers: res.headers, text, body };
}

export const callTool = (handler: (req: Request) => Promise<Response>, name: string, args: unknown, key?: string | null) =>
  rpc(handler, "tools/call", { name, arguments: args }, key);
