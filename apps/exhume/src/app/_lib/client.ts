"use client";
// Small helpers for the screens: fetch JSON with loading and error states, and post JSON.
import { useCallback, useEffect, useState } from "react";
import { errorText } from "./format.ts";

export type Load<T> = { state: "loading" } | { state: "error"; message: string; status: number } | { state: "ready"; data: T };
export class RequestFailed extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly data: Record<string, unknown>,
  ) {
    super(message);
  }
}
export async function send<T>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, { method, ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }) });
  const data = (await res.json().catch(() => ({}))) as { error?: unknown } & T;
  // A route's error may be a string or an object with a message (a task's `{ class, message }`): show only text.
  if (!res.ok) throw new RequestFailed(errorText(data.error, `The request failed (${res.status}).`), res.status, data as Record<string, unknown>);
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
      (err: unknown) => live && setLoad({ state: "error", message: err instanceof Error ? err.message : "The request failed.", status: err instanceof RequestFailed ? err.status : 0 }),
    );
    return () => {
      live = false;
    };
  }, [url, n]);
  const reload = useCallback(() => setN((x) => x + 1), []);
  return { ...load, reload };
}
