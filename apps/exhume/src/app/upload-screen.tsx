"use client";
// Upload: the fastest ways in first (the three ready-made demo comparisons, each named for what it shows, and "Try a
// sample"), then the drop zone for 2 to 6 quotes of the visitor's own. It follows a run until it is ready, lists the
// visitor's own comparisons, and says how many comparisons the workspace has left today. On the fake provider the
// app can read only the sample quotes, and the screen says so; live, it reads any quote.
import { AIBadge, StateNotice } from "@ossuary/skeleton/ui";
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
  const [over, setOver] = useState(false);
  const [run, setRun] = useState<{ id: string } | null>(null);
  /** Which control started the run or hit the error, so its notice shows beside that control. */
  const [from, setFrom] = useState<"sample" | "upload">("upload");
  const [error, setError] = useState<string | null>(null);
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
    return begin("upload", () => fetch("/api/exhume/upload", { method: "POST", body }));
  };
  const trySample = () => begin("sample", () => fetch("/api/exhume/samples/run", { method: "POST" }));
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

  const notices = (
    <>
      {run ? <StateNotice state="loading">Reading the quotes, checking every figure and working out the landed cost. This takes under a minute.</StateNotice> : null}
      {error ? <StateNotice state="error">{error}</StateNotice> : null}
    </>
  );

  return (
    <main>
      <h1>Compare supplier quotes</h1>
      <p className="ex-lead">
        Exhume turns 2 to 6 messy supplier quotes (PDF, email, spreadsheet or CSV) into one landed-cost comparison in naira: goods, freight, insurance, duty and local charges. Every figure links to the line it came from. <AIBadge detail="Exhume reads the quotes with AI and checks every figure in code" />
      </p>

      <section aria-labelledby="ex-demos-head">
        <h2 id="ex-demos-head">Open a ready-made comparison</h2>
        <ul className="ex-demos">
          {DEMOS.map((d, n) => {
            const row = demoRows.get(n);
            const body = (
              <>
                <span className="ex-demo-title">{d.title}</span>
                <span className="ex-demo-blurb">{d.blurb}</span>
              </>
            );
            return (
              <li key={d.fixture}>
                {row ? (
                  <a className="ex-demo-card" href={`/c/${encodeURIComponent(row.id)}`}>
                    {body}
                    <span className="ex-demo-go">Open this comparison<span aria-hidden="true"> &rarr;</span></span>
                  </a>
                ) : (
                  <div className="ex-demo-card" data-state="waiting">
                    {body}
                    <span className="bone-muted">{list.state === "error" ? "Can't be opened right now." : "Getting it ready…"}</span>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
        <div className="ex-actions ex-try">
          <button type="button" className="bone-button" data-variant="primary" disabled={run !== null || outOfSlots} onClick={() => void trySample()}>Try a sample</button>
          <span className="bone-muted">Or run four sample quotes (one PDF, one email, one spreadsheet, one CSV) through the whole pipeline now.</span>
        </div>
        {from === "sample" ? notices : null}
      </section>

      <section aria-labelledby="ex-upload-head">
        <h2 id="ex-upload-head">Compare your own quotes</h2>
        <p className="bone-muted">
          {samplesOnly === true
            ? "This demo is running without a live AI model, so it can read only the four sample quotes below. Download them and drop them here, or use “Try a sample”. Any other file is refused."
            : samplesOnly === false
              ? "Drop 2 to 6 quotes: PDF, email (.eml), Excel (.xlsx) or CSV, up to 10 MB each. AI reads each quote, and code checks every figure against the quote’s own text before it counts."
              : "Drop 2 to 6 quotes: PDF, email (.eml), Excel (.xlsx) or CSV, up to 10 MB each."}
        </p>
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
        {files.length === 0 ? <StateNotice state="empty">{samplesOnly ? "No files yet. Add at least two of the sample quotes." : "No files yet. Add at least two quotes."}</StateNotice> : (
          <ul aria-label="Chosen files">
            {files.map((f, i) => (
              <li key={`${f.name}-${i}`}>
                {f.name} <span className="bone-muted">({kb(f.size)})</span>{" "}
                <button type="button" className="bone-button" aria-label={`Remove ${f.name}`} onClick={() => setFiles(files.filter((_, j) => j !== i))}>Remove</button>
              </li>
            ))}
          </ul>
        )}
        <p className="ex-actions">
          <button type="button" className="bone-button" data-variant="primary" disabled={files.length < 2 || run !== null || outOfSlots} onClick={() => void start()}>
            {run && from === "upload" ? "Comparing…" : "Compare quotes"}
          </button>
        </p>
        {from === "upload" ? notices : null}
        {shownDaily ? (
          <p className="bone-muted" role="status">
            {shownDaily.left > 0 ? `You can run ${shownDaily.left} more comparison${shownDaily.left === 1 ? "" : "s"} today (${shownDaily.cap} a day in this demo, sample runs included).` : `This workspace has used its ${shownDaily.cap} comparisons for today. You can run more tomorrow (from midnight UTC). The ready-made comparisons above stay open.`}
          </p>
        ) : null}

        <details className="ex-samples" open={samplesOnly === true || undefined}>
          <summary>Sample quotes to download</summary>
          <p className="bone-muted">
            Four synthetic supplier quotes, one in each format Exhume reads. &ldquo;Try a sample&rdquo; compares them; you can also download them and upload them yourself.
            {samplesOnly ? " Without a live AI model, these are the only quotes this demo can read." : ""}
          </p>
          {samples.state === "loading" ? <StateNotice state="loading" /> : null}
          {samples.state === "error" ? <StateNotice state="error">{samples.message}</StateNotice> : null}
          {samples.state === "ready" && samples.data.files.length === 0 ? <StateNotice state="empty">No sample quotes are bundled with this server.</StateNotice> : null}
          {samples.state === "ready" && samples.data.files.length > 0 ? (
            <ul>
              {samples.data.files.map((f) => (
                <li key={f.name}><a href={f.url} download={f.name}>{f.name}</a> <span className="bone-muted">({kb(f.size)})</span></li>
              ))}
            </ul>
          ) : null}
        </details>
      </section>

      <h2>Your comparisons</h2>
      {list.state === "loading" ? <StateNotice state="loading">Loading your comparisons…</StateNotice> : null}
      {list.state === "error" ? <StateNotice state="error">{list.message}</StateNotice> : null}
      {list.state === "ready" && own.length === 0 ? <StateNotice state="empty">None yet. The ready-made comparisons are at the top of this page.</StateNotice> : null}
      {list.state === "ready" && own.length > 0 ? (
        <ul>
          {own.map((c) => (
            <li key={c.id}>
              <a href={`/c/${encodeURIComponent(c.id)}`}>Comparison of {when(c.createdAt)}</a>{" "}
              <span className={c.status === "failed" ? "ex-warn-text" : "bone-muted"}>· {statusText(c.status)}</span>{" "}
              {c.status !== "running" ? <button type="button" className="bone-button" aria-label={`Delete the comparison of ${when(c.createdAt)}`} onClick={() => void remove(c.id)}>Delete</button> : null}
            </li>
          ))}
        </ul>
      ) : null}
      {list.state === "ready" ? <p className="bone-muted">Comparisons, the quotes and any supplier contact details in them are deleted after {list.data.retentionDays} days, or when you delete them.</p> : null}
    </main>
  );
}
