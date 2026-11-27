"use client";
// Upload: drop 2 to 6 quotes (or try the sample set), start a comparison, watch it run, then open it. Also lists
// earlier comparisons with the demo ones, and how many comparisons the workspace has left today.
import { AIBadge, StateNotice } from "@ossuary/skeleton/ui";
import { useEffect, useRef, useState } from "react";
import { RequestFailed, send, useJson } from "./_lib/client.ts";
import { errorText, statusText, tooLargeText } from "./_lib/format.ts";

interface Listed { id: string; status: string; today: string; demo: boolean; createdAt: string }
interface Daily { left: number; cap: number }
interface Sample { name: string; size: number; url: string }
/** A task as GET /api/tasks/:id returns it; a failed run's error is an object, never a string. */
interface TaskView { status: string; error: { class: string; message: string } | null }
const ACCEPT = ".pdf,.eml,.xlsx,.csv";
const MAX_FILE = 10 * 1024 * 1024;

export function UploadScreen() {
  const list = useJson<{ comparisons: Listed[]; daily: Daily; retentionDays: number }>("/api/exhume/comparisons");
  const samples = useJson<{ files: Sample[] }>("/api/exhume/samples");
  const [files, setFiles] = useState<File[]>([]);
  const [over, setOver] = useState(false);
  const [run, setRun] = useState<{ id: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [daily, setDaily] = useState<Daily | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const shownDaily = daily ?? (list.state === "ready" ? list.data.daily : null);
  const outOfSlots = shownDaily !== null && shownDaily.left <= 0;

  const add = (more: FileList | File[]) => {
    const all = [...files, ...Array.from(more)].slice(0, 6);
    const big = all.find((f) => f.size > MAX_FILE);
    setError(big ? tooLargeText(big.name, big.size, MAX_FILE) : null);
    setFiles(all.filter((f) => f.size <= MAX_FILE));
  };
  async function begin(request: () => Promise<Response>) {
    setError(null);
    try {
      const res = await request();
      const data = (await res.json().catch(() => ({}))) as { id?: string; error?: unknown; daily?: Daily };
      if (data.daily) setDaily(data.daily);
      if (!res.ok || !data.id) throw new Error(errorText(data.error, `The upload failed (${res.status}).`));
      setRun({ id: data.id });
    } catch (e) {
      setError(e instanceof Error ? e.message : "The upload failed.");
    }
  }
  const start = () => {
    const body = new FormData();
    files.forEach((f) => body.append("files", f));
    return begin(() => fetch("/api/exhume/upload", { method: "POST", body }));
  };
  const trySample = () => begin(() => fetch("/api/exhume/samples/run", { method: "POST" }));
  const remove = async (id: string) => {
    setError(null);
    try {
      await send("DELETE", `/api/exhume/comparisons/${encodeURIComponent(id)}`);
      list.reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't delete it.");
    }
  };

  // Follow the task until the comparison is ready, or the task fails.
  useEffect(() => {
    if (!run) return;
    let live = true;
    const tick = async () => {
      try {
        const t = await send<TaskView>("GET", `/api/tasks/${encodeURIComponent(run.id)}`);
        if (!live) return;
        if (t.status === "completed") return void window.location.assign(`/c/${encodeURIComponent(run.id)}`);
        if (["failed", "stopped", "undone"].includes(t.status)) {
          setRun(null);
          setError(errorText(t.error, "The comparison didn't finish. Check the files and try again."));
          list.reload();
          return;
        }
      } catch (e) {
        if (e instanceof RequestFailed && e.status === 404) {
          if (!live) return;
          setRun(null);
          setError("That comparison can't be found any more.");
          return;
        }
        /* keep polling; the next tick tells us */
      }
      if (live) setTimeout(tick, 1000);
    };
    void tick();
    return () => {
      live = false;
    };
    // The effect follows one run; list.reload is stable.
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
        <input ref={input} type="file" multiple accept={ACCEPT} hidden onChange={(e) => (e.target.files && add(e.target.files), (e.target.value = ""))} aria-label="Choose quote files" />
        <button type="button" className="bone-button" onClick={() => input.current?.click()}>Choose files</button>
      </div>
      {files.length === 0 ? <StateNotice state="empty">No files yet. Add at least two quotes, or try the sample set below.</StateNotice> : (
        <ul aria-label="Chosen files">
          {files.map((f, i) => (
            <li key={`${f.name}-${i}`}>
              {f.name} <span className="bone-muted">({Math.max(1, Math.round(f.size / 1024))} KB)</span>{" "}
              <button type="button" className="bone-button" aria-label={`Remove ${f.name}`} onClick={() => setFiles(files.filter((_, j) => j !== i))}>Remove</button>
            </li>
          ))}
        </ul>
      )}
      <p className="ex-actions">
        <button type="button" className="bone-button" data-variant="primary" disabled={files.length < 2 || run !== null || outOfSlots} onClick={() => void start()}>
          {run ? "Comparing…" : "Compare quotes"}
        </button>
        <button type="button" className="bone-button" disabled={run !== null || outOfSlots} onClick={() => void trySample()}>Try a sample</button>
      </p>
      {shownDaily ? (
        <p className="bone-muted" role="status">
          {shownDaily.left > 0 ? `You can run ${shownDaily.left} more comparison${shownDaily.left === 1 ? "" : "s"} today (${shownDaily.cap} a day in this demo).` : `This workspace has used its ${shownDaily.cap} comparisons for today. You can run more tomorrow (from midnight UTC).`}
        </p>
      ) : null}
      {run ? <StateNotice state="loading">Reading the quotes, checking every figure and working out the landed cost. This takes under a minute.</StateNotice> : null}
      {error ? <StateNotice state="error">{error}</StateNotice> : null}

      <details className="ex-samples">
        <summary>Sample quotes</summary>
        <p className="bone-muted">Four synthetic supplier quotes, one in each format Exhume reads. &ldquo;Try a sample&rdquo; compares them; you can also download them and upload them yourself. When the demo runs without a live model, these are the only quotes it can read.</p>
        {samples.state === "loading" ? <StateNotice state="loading" /> : null}
        {samples.state === "error" ? <StateNotice state="error">{samples.message}</StateNotice> : null}
        {samples.state === "ready" && samples.data.files.length === 0 ? <StateNotice state="empty">No sample quotes are bundled with this server.</StateNotice> : null}
        {samples.state === "ready" && samples.data.files.length > 0 ? (
          <ul>
            {samples.data.files.map((f) => (
              <li key={f.name}><a href={f.url} download={f.name}>{f.name}</a> <span className="bone-muted">({Math.max(1, Math.round(f.size / 1024))} KB)</span></li>
            ))}
          </ul>
        ) : null}
      </details>

      <h2>Your comparisons</h2>
      {list.state === "loading" ? <StateNotice state="loading">Loading your comparisons…</StateNotice> : null}
      {list.state === "error" ? <StateNotice state="error">{list.message}</StateNotice> : null}
      {list.state === "ready" && list.data.comparisons.length === 0 ? <StateNotice state="empty">No comparisons yet.</StateNotice> : null}
      {list.state === "ready" && list.data.comparisons.length > 0 ? (
        <>
          <ul>
            {list.data.comparisons.map((c) => (
              <li key={c.id}>
                <a href={`/c/${encodeURIComponent(c.id)}`}>{c.demo ? "Demo comparison" : "Comparison"} · {c.today}</a>{" "}
                <span className={c.status === "failed" ? "ex-warn-text" : "bone-muted"}>· {statusText(c.status)}</span>{" "}
                {!c.demo && c.status !== "running" ? <button type="button" className="bone-button" aria-label={`Delete the comparison of ${c.today}`} onClick={() => void remove(c.id)}>Delete</button> : null}
              </li>
            ))}
          </ul>
          <p className="bone-muted">Comparisons, the quotes and any supplier contact details in them are deleted after {list.data.retentionDays} days, or when you delete them.</p>
        </>
      ) : null}
    </main>
  );
}
