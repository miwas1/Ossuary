// Exhume's tables, in the `exhume` schema (D-147). Money is integer kobo or integer minor units; every row that
// belongs to a person's work carries workspace_id. Supplier contact data lives only in extractions.contact and
// outbox.to_addr, so deleting a comparison deletes it (requirement 19).
import type { AppMigration } from "@ossuary/skeleton";

export const APP_ID = "exhume";
export const MIGRATIONS: AppMigration[] = [
  {
    id: "0001_tables",
    statements: [
      `create table if not exists exhume.comparisons (
        id text primary key, workspace_id text not null, task_id text not null, status text not null default 'running',
        today text not null, tables_snapshot jsonb not null default '{}'::jsonb, shortlist jsonb not null default '{}'::jsonb,
        result jsonb, demo boolean not null default false, created_at timestamptz not null default now())`,
      `create index if not exists comparisons_ws on exhume.comparisons (workspace_id, created_at desc)`,
      `create unique index if not exists comparisons_task on exhume.comparisons (task_id)`,
      `create table if not exists exhume.documents (
        id text primary key, supplier_id text not null, comparison_id text not null references exhume.comparisons(id) on delete cascade, sha256 text not null,
        blob_key text not null, filename text not null, mime text, kind text not null, injection_signals jsonb not null default '[]'::jsonb,
        unique (comparison_id, sha256))`,
      `create table if not exists exhume.extractions (
        document_id text primary key references exhume.documents(id) on delete cascade, extraction jsonb not null,
        checks jsonb not null default '{}'::jsonb, edits jsonb not null default '{}'::jsonb, issues jsonb not null default '[]'::jsonb, contact jsonb)`,
      `create table if not exists exhume.fx_rates (
        workspace_id text not null, currency text not null, rate_micro bigint not null, as_of text not null, source text not null, demo boolean not null default false,
        primary key (workspace_id, currency))`,
      `create table if not exists exhume.duty_rates (
        workspace_id text not null, category text not null, rate_bp integer not null, as_of text not null, source text not null, demo boolean not null default false,
        primary key (workspace_id, category))`,
      `create table if not exists exhume.local_charges (
        workspace_id text not null, name text not null, basis text not null, amount bigint not null, as_of text not null, source text not null, demo boolean not null default false,
        primary key (workspace_id, name))`,
      `create table if not exists exhume.outbox (
        id text primary key, workspace_id text not null, comparison_id text not null references exhume.comparisons(id) on delete cascade, supplier_id text not null,
        to_addr text, subject text not null, body text not null, status text not null default 'drafted', approval_id text, created_at timestamptz not null default now())`,
      `create table if not exists exhume.shortlist_log (
        comparison_id text not null references exhume.comparisons(id) on delete cascade, seq integer not null, actor text not null, item text not null,
        before_supplier text, after_supplier text, undone boolean not null default false, primary key (comparison_id, seq))`,
    ],
  },
];
