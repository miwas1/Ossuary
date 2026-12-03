"use client";
// Small helpers for the screens: fetch JSON with loading and error states, post JSON, and read a streamed turn.
import { useCallback, useEffect, useState } from "react";

export type Load<T> = { state: "loading" } | { state: "error"; message: string } | { state: "ready"; data: T };

export class ApiError extends Error {
  readonly status: number;
  readonly body: unknown;
  constructor(message: string, status: number, body: unknown) {
    super(message);
    this.status = status;
    this.body = body;
  }
}

export async function send<T>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, { method, ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }) });
  const data = (await res.json().catch(() => ({}))) as { error?: string; message?: string } & T;
  if (!res.ok) throw new ApiError(data.message ?? data.error ?? `The request failed (${res.status}).`, res.status, data);
  return data;
}

export function useJson<T>(url: string | null): Load<T> & { reload: () => void } {
  const [load, setLoad] = useState<Load<T>>({ state: "loading" });
  const [n, setN] = useState(0);
  useEffect(() => {
    if (!url) return;
    let live = true;
    setLoad((l) => (l.state === "ready" ? l : { state: "loading" }));
    send<T>("GET", url).then(
      (data) => live && setLoad({ state: "ready", data }),
      (err: unknown) => live && setLoad({ state: "error", message: err instanceof Error ? err.message : "The request failed." }),
    );
    return () => {
      live = false;
    };
  }, [url, n]);
  const reload = useCallback(() => setN((x) => x + 1), []);
  return { ...load, reload };
}

export interface TurnDone {
  turn: number;
  withheld: boolean;
  ended: boolean;
  endReason: string | null;
  crisis: boolean;
  answered: number;
}

/** Send one text turn and call `onDelta` for each piece of the examiner's reply as it arrives. */
export async function streamTurn(session: string, text: string, requestId: string, onDelta: (piece: string) => void, signal?: AbortSignal): Promise<TurnDone> {
  const res = await fetch("/api/chat", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ session, text, requestId }), ...(signal ? { signal } : {}) });
  if (!res.ok || !res.body) {
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    throw new ApiError(data.error ?? `The request failed (${res.status}).`, res.status, data);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let done: TurnDone | undefined;
  for (;;) {
    const r = await reader.read();
    if (r.done) break;
    buffer += decoder.decode(r.value, { stream: true });
    for (let end = buffer.indexOf("\n\n"); end >= 0; end = buffer.indexOf("\n\n")) {
      const block = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      const event = /^event: (.+)$/m.exec(block)?.[1];
      const raw = /^data: (.+)$/m.exec(block)?.[1];
      if (!raw) continue;
      const data = JSON.parse(raw) as Record<string, unknown>;
      if (event === "error") throw new ApiError(String(data.error), data.code === "turn_in_progress" ? 409 : 500, data);
      if (event === "done") done = data as unknown as TurnDone;
      else if (typeof data.delta === "string") onDelta(data.delta);
    }
  }
  if (!done) throw new ApiError("The reply stopped early. Please try again.", 500, {});
  return done;
}
