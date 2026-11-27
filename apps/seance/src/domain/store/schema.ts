// Séance's own tables, in the `seance` Postgres schema (D-147). Every row is keyed by the session's task ID or the
// workspace; no column holds a name, age, school or contact detail. Transcripts and attempts hold the student's words
// after redaction and are purged 24 hours after a session ends (Requirement 20).
import type { AppMigration } from "@ossuary/skeleton";

export const APP_ID = "seance";

export const MIGRATIONS: AppMigration[] = [
  {
    id: "0001_tables",
    statements: [
      `create table if not exists seance.sessions (
        task_id text primary key,
        workspace_id text not null,
        exam text not null,
        subject text not null,
        topics jsonb not null,
        mode text not null,
        started_at timestamptz not null default now(),
        deadline_at timestamptz,
        ended_at timestamptz,
        end_reason text,
        current_question_id text,
        retries integer not null default 0,
        asked jsonb not null default '[]'::jsonb,
        mastery jsonb not null default '{}'::jsonb,
        turn_count integer not null default 0,
        crisis boolean not null default false,
        demo boolean not null default true,
        placeholder boolean not null default false,
        seeded boolean not null default false,
        purge_at timestamptz
      )`,
      `create index if not exists sessions_workspace on seance.sessions (workspace_id, started_at)`,
      `create table if not exists seance.turns (
        task_id text not null,
        turn integer not null,
        role text not null,
        text text not null,
        latency_ms integer,
        model_tier text,
        served_models jsonb not null default '[]'::jsonb,
        created_at timestamptz not null default now(),
        primary key (task_id, turn, role)
      )`,
      `create table if not exists seance.attempts (
        task_id text not null,
        turn integer not null,
        question_id text not null,
        topic_code text not null,
        kind text not null,
        given text not null,
        correct boolean,
        marked_by text not null,
        primary key (task_id, turn)
      )`,
      `create table if not exists seance.scorecards (
        task_id text primary key,
        workspace_id text not null,
        body jsonb not null,
        written_by jsonb not null default '[]'::jsonb,
        turn_models jsonb not null default '[]'::jsonb,
        created_at timestamptz not null default now(),
        purge_at timestamptz
      )`,
      `create table if not exists seance.flags (
        id text primary key default gen_random_uuid()::text,
        task_id text not null,
        turn integer not null,
        category text not null,
        created_at timestamptz not null default now()
      )`,
      `create table if not exists seance.reports (
        id text primary key default gen_random_uuid()::text,
        task_id text,
        screen text not null,
        reason text not null,
        note text,
        created_at timestamptz not null default now()
      )`,
      `create table if not exists seance.fairness (
        task_id text primary key,
        fair boolean not null,
        created_at timestamptz not null default now()
      )`,
    ],
  },
  {
    // `latency_ms` is now the time to the first thing the student hears or reads (the CNV latency budget), and
    // `total_ms` the whole turn (D-168).
    id: "0002_turn_total",
    statements: [`alter table seance.turns add column if not exists total_ms integer`, `create index if not exists sessions_purge on seance.sessions (purge_at)`, `create index if not exists scorecards_purge on seance.scorecards (purge_at)`],
  },
];

export const FLAG_CATEGORIES = ["crisis", "cheating", "inappropriate", "personal_details", "injection", "disclosure_missing"] as const;
export type FlagCategory = (typeof FLAG_CATEGORIES)[number];
export const END_REASONS = ["time", "turns", "stop", "crisis", "done"] as const;
export type EndReason = (typeof END_REASONS)[number];
