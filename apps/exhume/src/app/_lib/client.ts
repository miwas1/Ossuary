"use client";
// Small helpers for the screens: fetch JSON with loading and error states, and post JSON.
import { useCallback, useEffect, useState } from "react";

export type Load<T> = { state: "loading" } | { state: "error"; message: string } | { state: "ready"; data: T };
export async function send<T>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, { method, ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }) });
  const data = (await res.json().catch(() => ({}))) as { error?: string } & T;
  if (!res.ok) throw new Error(data.error ?? `The request failed (${res.status}).`);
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
