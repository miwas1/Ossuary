"use client";
// Upload: the fastest ways in first (the three ready-made demo comparisons, each named for what it shows, and "Try a
// sample"), then the drop zone for 2 to 6 quotes of the visitor's own. It follows a run until it is ready, lists the
// visitor's own comparisons, and says how many comparisons the workspace has left today. On the fake provider the
// app can read only the sample quotes, and the screen says so; live, it reads any quote.
import { AIBadge, AppIcon, StateNotice } from "@ossuary/skeleton/ui";
import { useEffect, useRef, useState } from "react";
import { DEMOS, demoIndex } from "../domain/demos.ts";
import { RequestFailed, send, useJson } from "./_lib/client.ts";
import { errorText, statusText, tooLargeText } from "./_lib/format.ts";

interface Listed { id: string; status: string; today: string; demo: boolean; createdAt: string }
interface Daily { left: number; cap: number }
interface Sample { name: string; size: number; url: string }
/** A task as GET /api/tasks/:id returns it; a failed run's error is an object, never a string. */
interface TaskView { status: string; error: { class: string; message: string } | null }
const ACCEPT = ".pdf,.eml,.xlsx,.csv";
const MAX_FILE = 10 * 1024 * 1024;
const kb = (bytes: number) => `${Math.max(1, Math.round(bytes / 1024))} KB`;
const when = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso.slice(0, 10) : d.toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" });
};

export function UploadScreen() {
  const list = useJson<{ comparisons: Listed[]; daily: Daily; retentionDays: number }>("/api/exhume/comparisons");
  const samples = useJson<{ files: Sample[]; samplesOnly?: boolean }>("/api/exhume/samples");
  const [files, setFiles] = useState<File[]>([]);
  const [starting, setStarting] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [over, setOver] = useState(false);
  const [run, setRun] = useState<{ id: string } | null>(null);
  /** Which control started the run or hit the error, so its notice shows beside that control. */
  const [from, setFrom] = useState<"sample" | "upload">("upload");
  const [error, setError] = useState<string | null>(null);
  const [stopped, setStopped] = useState(false);
  const [daily, setDaily] = useState<Daily | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const shownDaily = daily ?? (list.state === "ready" ? list.data.daily : null);
  const outOfSlots = shownDaily !== null && shownDaily.left <= 0;
  // Unknown until the samples route answers; true on the fake provider, where only the sample quotes can be read.
  const samplesOnly = samples.state === "ready" ? samples.data.samplesOnly === true : null;
  const demoRows = new Map<number, Listed>();
  const own: Listed[] = [];
  if (list.state === "ready") {
    for (const c of list.data.comparisons) {
      const n = c.demo ? demoIndex(c.id) : null;
      if (n !== null) demoRows.set(n, c);
      else if (!c.demo) own.push(c);
    }
  }

  const add = (more: FileList | File[]) => {
    const all = [...files, ...Array.from(more)].slice(0, 6);
    const big = all.find((f) => f.size > MAX_FILE);
    setFrom("upload");
    setError(big ? tooLargeText(big.name, big.size, MAX_FILE) : null);
    setFiles(all.filter((f) => f.size <= MAX_FILE));
  };
  async function begin(origin: "sample" | "upload", request: () => Promise<Response>) {
    setFrom(origin);
    setStarting(true);
    setStopped(false);
    setError(null);
    try {
      const res = await request();
      const data = (await res.json().catch(() => ({}))) as { id?: string; error?: unknown; daily?: Daily };
      if (data.daily) setDaily(data.daily);
      if (!res.ok || !data.id) throw new Error(errorText(data.error, `The upload failed (${res.status}).`));
      setRun({ id: data.id });
    } catch (e) {
      setError(e instanceof Error ? e.message : "The upload failed.");
    } finally {
      setStarting(false);
    }
  }
  const start = () => {
    const body = new FormData();
    files.forEach((f) => body.append("files", f));
    return begin("upload", () => fetch("/api/exhume/upload", { method: "POST", body }));
  };
  const trySample = () => begin("sample", () => fetch("/api/exhume/samples/run", { method: "POST" }));
  const stop = async () => {
    if (!run) return;
    setStopping(true);
    setError(null);
    try {
      await send("POST", `/api/tasks/${encodeURIComponent(run.id)}/stop`);
    } catch (err) {
      setStopping(false);
      setError(err instanceof Error ? err.message : "Could not stop the comparison.");
    }
  };
  const remove = async (id: string) => {
    setFrom("upload");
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
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = async () => {
      try {
        const t = await send<TaskView>("GET", `/api/tasks/${encodeURIComponent(run.id)}`);
        if (!live) return;
        if (t.status === "completed") return void window.location.assign(`/c/${encodeURIComponent(run.id)}`);
        if (["failed", "stopped", "undone"].includes(t.status)) {
          setRun(null);
          setStopping(false);
          setStopped(t.status === "stopped");
          setError(t.status === "stopped" ? null : errorText(t.error, "The comparison didn't finish. Check the files and try again."));
          list.reload();
          return;
        }
      } catch (e) {
        if (e instanceof RequestFailed && e.status === 404) {
          if (!live) return;
          setRun(null);
          setStopping(false);
          setError("That comparison can't be found any more.");
          return;
        }
        /* keep polling; the next tick tells us */
      }
      if (live) timer = setTimeout(tick, 1000);
    };
    void tick();
    return () => {
      live = false;
      clearTimeout(timer);
    };
    // The effect follows one run; list.reload is stable.
  }, [run]);

  const busy = starting || run !== null;
  const notices = (
    <div className="ex-run-notices">
      {starting ? <StateNotice state="loading">Starting comparison…</StateNotice> : null}
      {run ? (
        <StateNotice state="loading">
          {stopping ? "Stopping comparison…" : "Reading quotes, checking sources and calculating landed costs."}
          {!stopping ? <button type="button" className="bone-button" data-variant="danger" onClick={() => void stop()}>Stop comparison</button> : null}
        </StateNotice>
      ) : null}
      {stopped ? <p role="status" className="bone-muted">Comparison stopped.</p> : null}
    </div>
  );

  return (
    <main className="ex-home">
      <header className="ex-hero">
        <div className="ex-hero-art" aria-hidden="true" />
        <div className="ex-hero-copy">
          <p className="bone-kicker">Supplier quote analysis</p>
          <h1>Know the cost <em>of every quote.</em></h1>
          <p>Compare supplier quotes in naira, including freight, insurance, duty and local charges. Trace every figure back to its source.</p>
          <div className="ex-actions">
            <a className="bone-button" data-variant="primary" href="#examples"><AppIcon name="table" /> View examples</a>
            <a className="bone-button" href="#upload"><AppIcon name="upload" /> Upload quotes</a>
          </div>
        </div>
        <div className="ex-hero-meta">
          <span><AppIcon name="check" /> Source-linked figures</span>
          <span><AppIcon name="file" /> PDF, email, Excel and CSV</span>
        </div>
      </header>

      <section id="examples" aria-labelledby="ex-demos-head">
        <div className="ex-section-head">
          <div>
            <h2 id="ex-demos-head">Example comparisons</h2>
            <p className="bone-muted">Open a prepared comparison or run the analysis on four sample files.</p>
          </div>
          <button type="button" className="bone-button" disabled={busy || outOfSlots} onClick={() => void trySample()}><AppIcon name="activity" /> Run sample analysis</button>
        </div>
        <ul className="ex-demos">
          {DEMOS.map((demo, index) => {
            const row = demoRows.get(index);
            const icon = (["table", "mail", "shield"] as const)[index] ?? "file";
            const content = (
              <>
                <span className="bone-icon-tile"><AppIcon name={icon} /></span>
                <span className="ex-demo-title">{demo.title}</span>
                <span className="ex-demo-blurb">{demo.blurb}</span>
              </>
            );
            return (
              <li key={demo.fixture}>
                {row ? (
                  <a className="ex-demo-card" href={`/c/${encodeURIComponent(row.id)}`}>
                    {content}
                    <span className="ex-demo-go">Open comparison</span>
                  </a>
                ) : (
                  <div className="ex-demo-card">
                    {content}
                    <span className="ex-demo-go bone-muted">{list.state === "error" ? "Unavailable" : "Loading comparison…"}</span>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
        {from === "sample" ? notices : null}
        {from === "sample" && error ? <StateNotice state="error">{error}</StateNotice> : null}
      </section>

      <div className="ex-workspace">
        <section id="upload" className="bone-card ex-upload" aria-labelledby="ex-upload-head">
          <div className="ex-section-head">
            <div><h2 id="ex-upload-head">New comparison</h2><p className="bone-muted">Add 2 to 6 PDF, .eml, .xlsx or CSV files. Maximum 10 MB each.</p></div>
            <AIBadge detail="Exhume reads the quotes with AI and checks every figure in code" />
          </div>
          {samplesOnly ? <p className="ex-inline-note">This demo accepts the four sample quotes available below.</p> : null}
          <div
            className="ex-drop"
            data-over={over}
            onDragOver={(event) => { event.preventDefault(); setOver(true); }}
            onDragLeave={() => setOver(false)}
            onDrop={(event) => { event.preventDefault(); setOver(false); add(event.dataTransfer.files); }}
          >
            <span className="bone-icon-tile"><AppIcon name="upload" /></span>
            <p>Drag your quotes here</p>
            <input ref={input} type="file" multiple accept={ACCEPT} hidden onChange={(event) => {
              if (event.target.files) add(event.target.files);
              event.target.value = "";
            }} aria-label="Choose quote files" />
            <button type="button" className="bone-button" onClick={() => input.current?.click()}>Choose files</button>
          </div>
          {files.length > 0 ? (
            <ul className="ex-list" aria-label="Chosen files">
              {files.map((file, index) => (
                <li key={`${file.name}-${index}`}>
                  <div><strong>{file.name}</strong> <span className="bone-muted">({kb(file.size)})</span></div>
                  <button type="button" className="bone-button" aria-label={`Remove ${file.name}`} onClick={() => setFiles(files.filter((_, position) => position !== index))}>Remove</button>
                </li>
              ))}
            </ul>
          ) : null}
          <div className="ex-actions ex-upload-actions">
            <button type="button" className="bone-button" data-variant="primary" disabled={files.length < 2 || busy || outOfSlots} onClick={() => void start()}>Compare quotes</button>
            <span className="bone-muted" aria-live="polite">{files.length} of 6 files selected</span>
          </div>
          {from === "upload" ? notices : null}
          {from === "upload" && error ? <StateNotice state="error">{error}</StateNotice> : null}
          {shownDaily ? (
            <p className="bone-muted ex-small" role="status">
              {shownDaily.left > 0 ? `${shownDaily.left} of ${shownDaily.cap} comparison runs available today, including sample runs.` : "Today's comparison runs are used up. The limit resets at midnight UTC. You can still open the examples."}
            </p>
          ) : null}
          <details className="ex-samples" open={samplesOnly === true || undefined}>
            <summary>Download sample quotes</summary>
            {samples.state === "loading" ? <StateNotice state="loading" /> : null}
            {samples.state === "error" ? <StateNotice state="error">{samples.message}</StateNotice> : null}
            {samples.state === "ready" && samples.data.files.length === 0 ? <StateNotice state="empty">No sample quotes are available.</StateNotice> : null}
            {samples.state === "ready" && samples.data.files.length > 0 ? (
              <ul className="ex-list">
                {samples.data.files.map((file) => (
                  <li key={file.name}><a href={file.url} download={file.name}>{file.name}</a> <span className="bone-muted">{kb(file.size)}</span></li>
                ))}
              </ul>
            ) : null}
          </details>
        </section>

        <section className="bone-card" aria-labelledby="ex-history">
          <div className="ex-section-head"><h2 id="ex-history">Your comparisons</h2><span className="bone-icon-tile"><AppIcon name="stack" /></span></div>
          {list.state === "loading" ? <StateNotice state="loading">Loading your comparisons…</StateNotice> : null}
          {list.state === "error" ? <StateNotice state="error">{list.message} <button type="button" className="bone-button" onClick={list.reload}>Try again</button></StateNotice> : null}
          {list.state === "ready" && own.length === 0 ? <StateNotice state="empty">Comparisons you run will appear here.</StateNotice> : null}
          {list.state === "ready" && own.length > 0 ? (
            <ul className="ex-list">
              {own.map((comparison) => (
                <li key={comparison.id}>
                  <div>
                    <a href={`/c/${encodeURIComponent(comparison.id)}`}>Comparison of {when(comparison.createdAt)}</a>
                    <div className={comparison.status === "failed" ? "ex-warn-text" : "bone-muted"}>{statusText(comparison.status)}</div>
                  </div>
                  {comparison.status !== "running" ? <button type="button" className="bone-button" aria-label={`Delete the comparison of ${when(comparison.createdAt)}`} onClick={() => void remove(comparison.id)}>Delete</button> : null}
                </li>
              ))}
            </ul>
          ) : null}
          {list.state === "ready" ? <p className="bone-muted ex-small">Comparisons, quotes and supplier contact details are deleted after {list.data.retentionDays} days, or when you delete them.</p> : null}
        </section>
      </div>
    </main>
  );
}
