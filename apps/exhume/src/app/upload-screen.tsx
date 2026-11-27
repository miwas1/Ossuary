"use client";
// Upload: drop 2 to 6 quotes, start a comparison, watch it run, then open it. Also lists earlier comparisons, with the demo ones.
import { AIBadge, StateNotice } from "@ossuary/skeleton/ui";
import { useEffect, useRef, useState } from "react";
import { send, useJson } from "./_lib/client.ts";

interface Listed { id: string; status: string; today: string; demo: boolean; createdAt: string }
const ACCEPT = ".pdf,.eml,.xlsx,.csv";

export function UploadScreen() {
  const list = useJson<{ comparisons: Listed[] }>("/api/exhume/comparisons");
  const [files, setFiles] = useState<File[]>([]);
  const [over, setOver] = useState(false);
  const [run, setRun] = useState<{ id: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);

  const add = (more: FileList | File[]) => setFiles((cur) => [...cur, ...Array.from(more)].slice(0, 6));
  async function start() {
    setError(null);
    const body = new FormData();
    files.forEach((f) => body.append("files", f));
    try {
      const res = await fetch("/api/exhume/upload", { method: "POST", body });
      const data = (await res.json()) as { id?: string; error?: string };
      if (!res.ok || !data.id) throw new Error(data.error ?? `The upload failed (${res.status}).`);
      setRun({ id: data.id });
    } catch (e) {
      setError(e instanceof Error ? e.message : "The upload failed.");
    }
  }
  // Follow the task until the comparison is ready, or the task fails.
  useEffect(() => {
    if (!run) return;
    let live = true;
    const tick = async () => {
      try {
        const t = await send<{ status: string; error?: string }>("GET", `/api/tasks/${run.id}`);
        if (!live) return;
        if (t.status === "completed") return void window.location.assign(`/c/${run.id}`);
        if (["failed", "stopped"].includes(t.status)) {
          setRun(null);
          setError(t.error ?? "The comparison didn't finish. Check the files and try again.");
          return;
        }
      } catch {
        /* keep polling; the next tick tells us */
      }
      setTimeout(tick, 1000);
    };
    void tick();
    return () => {
      live = false;
    };
  }, [run]);

  return (
    <main>
      <h1>Compare supplier quotes</h1>
      <p className="bone-muted">Drop 2 to 6 quotes (PDF, email, spreadsheet or CSV). You get one landed-cost comparison in naira, and every figure shows where it came from. <AIBadge detail="Exhume reads the quotes with AI and checks every figure in code" /></p>
      <div
        className="ex-drop"
        data-over={over}
        onDragOver={(e) => (e.preventDefault(), setOver(true))}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => (e.preventDefault(), setOver(false), add(e.dataTransfer.files))}
      >
        <p>Drag quotes here, or</p>
        <input ref={input} type="file" multiple accept={ACCEPT} hidden onChange={(e) => e.target.files && add(e.target.files)} aria-label="Choose quote files" />
        <button type="button" className="bone-button" onClick={() => input.current?.click()}>Choose files</button>
      </div>
      {files.length === 0 ? <StateNotice state="empty">No files yet. Add at least two quotes.</StateNotice> : (
        <ul aria-label="Chosen files">
          {files.map((f, i) => (
            <li key={`${f.name}-${i}`}>
              {f.name} <span className="bone-muted">({Math.max(1, Math.round(f.size / 1024))} KB)</span>{" "}
              <button type="button" className="bone-button" aria-label={`Remove ${f.name}`} onClick={() => setFiles(files.filter((_, j) => j !== i))}>Remove</button>
            </li>
          ))}
        </ul>
      )}
      <p>
        <button type="button" className="bone-button" data-variant="primary" disabled={files.length < 2 || run !== null} onClick={() => void start()}>
          {run ? "Comparing…" : "Compare quotes"}
        </button>
      </p>
      {run ? <StateNotice state="loading">Reading the quotes, checking every figure and working out the landed cost. This takes under a minute.</StateNotice> : null}
      {error ? <StateNotice state="error">{error}</StateNotice> : null}
      <h2>Your comparisons</h2>
      {list.state === "loading" ? <StateNotice state="loading" /> : null}
      {list.state === "error" ? <StateNotice state="error">{list.message}</StateNotice> : null}
      {list.state === "ready" && list.data.comparisons.length === 0 ? <StateNotice state="empty">No comparisons yet.</StateNotice> : null}
      {list.state === "ready" && list.data.comparisons.length > 0 ? (
        <ul>
          {list.data.comparisons.map((c) => (
            <li key={c.id}>
              <a href={`/c/${c.id}`}>{c.demo ? "Demo comparison" : "Comparison"} · {c.today}</a> <span className="bone-muted">· {c.status.replace("_", " ")}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </main>
  );
}
