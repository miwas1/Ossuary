"use client";
// Settings: this workspace's FX, duty and local-charge tables. Seeded with demo values, clearly labelled "demo rates, not live", and editable.
import { StateNotice } from "@ossuary/skeleton/ui";
import { useState } from "react";
import { send, useJson } from "../_lib/client.ts";

interface Tables {
  fx: { currency: string; rateMicro: number; asOf: string; source: string; demo: boolean }[];
  duty: { category: string; rateBp: number; asOf: string; source: string; demo: boolean }[];
  local: { name: string; basis: "fixed_kobo" | "bp_of_goods"; amount: number; asOf: string; source: string; demo: boolean }[];
}
const today = () => new Date().toISOString().slice(0, 10);

function Row({ table, row, onSaved, fields }: { table: "fx" | "duty" | "local"; row: Record<string, string | number | boolean>; onSaved: () => void; fields: { key: string; label: string; scale?: number }[] }) {
  const [v, setV] = useState<Record<string, string>>(() => Object.fromEntries(fields.map((f) => [f.key, String(f.scale ? Number(row[f.key]) / f.scale : row[f.key])])));
  const [err, setErr] = useState("");
  const save = async () => {
    setErr("");
    try {
      const body: Record<string, unknown> = { ...row, asOf: today(), source: "edited by you", demo: false };
      for (const f of fields) body[f.key] = typeof row[f.key] === "number" ? Math.round(Number(v[f.key]) * (f.scale ?? 1)) : v[f.key];
      await send("PUT", `/api/exhume/settings/${table}`, body);
      onSaved();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Couldn't save.");
    }
  };
  return (
    <tr>
      {fields.map((f) => (
        <td key={f.key}>
          <input className="ex-input" aria-label={`${f.label} for ${String(row[table === "fx" ? "currency" : table === "duty" ? "category" : "name"])}`} value={v[f.key]} onChange={(e) => setV({ ...v, [f.key]: e.target.value })} readOnly={f.key === "currency" || f.key === "category" || f.key === "name" || f.key === "basis"} />
        </td>
      ))}
      <td>{String(row.asOf)} · {String(row.source)}{row.demo ? " (demo)" : ""}</td>
      <td><button type="button" className="bone-button" onClick={() => void save()}>Save</button>{err ? <span role="alert"> {err}</span> : null}</td>
    </tr>
  );
}

export default function SettingsPage() {
  const q = useJson<Tables>("/api/exhume/settings");
  if (q.state === "loading") return <StateNotice state="loading">Loading this workspace&rsquo;s rates…</StateNotice>;
  if (q.state === "error") return <StateNotice state="error">{q.message}</StateNotice>;
  const t = q.data;
  const head = (cols: string[]) => <thead><tr>{cols.map((c) => <th scope="col" key={c}>{c}</th>)}<th scope="col">Date and source</th><th scope="col">Edit</th></tr></thead>;
  const empty = (what: string, effect: string) => <StateNotice state="empty">{`No ${what} in this workspace. ${effect}`}</StateNotice>;
  return (
    <main>
      <h1>Settings</h1>
      <p className="bone-card ex-warn" role="note">Demo rates, not live. Check every rate before you rely on a comparison. Editing a row records today&rsquo;s date and marks it as yours. A change applies to new comparisons; each comparison keeps the rates it used.</p>
      {t.fx.length + t.duty.length + t.local.length === 0 ? <StateNotice state="empty">This workspace has no rates yet. Comparisons can still run, but every foreign-currency figure shows &ldquo;no FX rate&rdquo; and every duty shows &ldquo;no duty rate&rdquo;.</StateNotice> : null}
      <h2>FX rates (₦ per one unit)</h2>
      {t.fx.length === 0 ? empty("FX rates", "A quote in another currency shows \u201cno FX rate\u201d and counts as incomplete.") : (
        <table className="ex-grid">{head(["Currency", "₦ per unit"])}<tbody>{t.fx.map((r) => <Row key={r.currency} table="fx" row={r} onSaved={q.reload} fields={[{ key: "currency", label: "Currency" }, { key: "rateMicro", label: "₦ per unit", scale: 1_000_000 }]} />)}</tbody></table>
      )}
      <h2>Duty by item category (% of customs value)</h2>
      {t.duty.length === 0 ? empty("duty rates", "Every item shows \u201cno duty rate\u201d and its supplier counts as incomplete.") : (
        <table className="ex-grid">{head(["Category", "Duty %"])}<tbody>{t.duty.map((r) => <Row key={r.category} table="duty" row={r} onSaved={q.reload} fields={[{ key: "category", label: "Category" }, { key: "rateBp", label: "Duty %", scale: 100 }]} />)}</tbody></table>
      )}
      <h2>Local charges (amount in ₦, or % of goods)</h2>
      {t.local.length === 0 ? empty("local charges", "Landed costs leave out port handling and clearing.") : (
        <table className="ex-grid">{head(["Charge", "Basis", "Amount"])}<tbody>{t.local.map((r) => <Row key={r.name} table="local" row={r} onSaved={q.reload} fields={[{ key: "name", label: "Charge" }, { key: "basis", label: "Basis" }, { key: "amount", label: "Amount: a fixed charge in kobo (₦1 = 100), or a share of goods in hundredths of a percent (1% = 100)" }]} />)}</tbody></table>
      )}
    </main>
  );
}
