// retrievalAnswer (ANS, 03 Requirement 9, D-110): retrieval is a `search` tool over Postgres full-text
// search, scoped to the workspace. Answers cite only passages a search returned, and say "I don't know"
// with an escalation when nothing relevant was found (UX-04).
import { randomUUID } from "node:crypto";
import { sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import type { DbHandle } from "../db/client.ts";
import { ManifestError } from "../errors.ts";
import type { ToolDef } from "../guard/tools.ts";
import type { StepRunner } from "./runtime.ts";
import type { RetrievalAnswerOutput, RetrievalAnswerPattern, Step } from "./types.ts";

export interface Passage {
  id: string;
  title: string;
  snippet: string;
  rank: number;
}

/** Up to three fragments of at most 60 words around the matches, with no highlight markup. */
const HEADLINE = 'StartSel="", StopSel="", MaxFragments=3, MinWords=20, MaxWords=60, FragmentDelimiter=" … "';

export function retrievalIndex(db: Pick<DbHandle, "execute">, appId: string) {
  return {
    async add(workspaceId: string, doc: { id?: string; title: string; body: string }): Promise<string> {
      const id = doc.id ?? randomUUID();
      await db.execute(sql`
        insert into bones.documents (id, app_id, workspace_id, title, body) values (${id}, ${appId}, ${workspaceId}, ${doc.title}, ${doc.body})
        on conflict (id) do update set title = excluded.title, body = excluded.body`);
      return id;
    },
    async search(workspaceId: string, query: string, limit = 5): Promise<Passage[]> {
      // The snippet is the text around the matching words, wherever they are in the document (D-131).
      const run = (q: SQL) =>
        db.execute(sql`
          select id, title, ts_headline('english', body, q, ${HEADLINE}) as snippet, ts_rank_cd(tsv, q) as rank
          from bones.documents, ${q} q
          where app_id = ${appId} and workspace_id = ${workspaceId} and tsv @@ q
          order by rank desc, id limit ${limit}`);
      // Every word must match first. If nothing does, any word may, so a full-sentence query still finds its document.
      let rows = await run(sql`websearch_to_tsquery('english', ${query})`);
      if (rows.length === 0) rows = await run(sql`to_tsquery('english', replace(plainto_tsquery('english', ${query})::text, '&', '|'))`);
      return rows.map((r) => ({ id: String(r.id), title: String(r.title), snippet: String(r.snippet), rank: Number(r.rank) }));
    },
  };
}

export const AnswerSchema = z.object({
  answer: z.string(),
  citations: z.array(z.object({ id: z.string(), title: z.string().optional() })),
});
export type Answer = z.infer<typeof AnswerSchema>;
export const I_DONT_KNOW = "I don't know.";

export function retrievalAnswer<I>(opts: { answer: Step<{ input: I }, Answer>; minRank?: number }): RetrievalAnswerPattern<I> {
  const minRank = opts.minRank ?? 0.01;
  if (!(minRank >= 0 && minRank <= 1)) throw new ManifestError("retrievalAnswer", [{ path: "minRank", message: `must be between 0 and 1, got ${minRank}` }]);
  return { kind: "retrieval-answer", answer: opts.answer, minRank };
}

export async function runRetrievalAnswer(
  pattern: RetrievalAnswerPattern<unknown>,
  input: unknown,
  run: StepRunner,
  services: { db: Pick<DbHandle, "execute">; appId: string; workspaceId: string },
): Promise<RetrievalAnswerOutput> {
  const index = retrievalIndex(services.db, services.appId);
  const hits = new Map<string, Passage>();
  const search: ToolDef<{ query: string }, Passage[]> = {
    name: "search",
    description: "Search this workspace's documents with a few keywords. Returns ranked passages with an id and title to cite.",
    input: z.object({ query: z.string().min(1).max(500) }),
    privileged: false,
    // Workspace documents are uploads: untrusted content (SEC-02, D-108).
    taints: true,
    async run({ query }) {
      const found = await index.search(services.workspaceId, query);
      for (const p of found) if (!hits.has(p.id) || hits.get(p.id)!.rank < p.rank) hits.set(p.id, p);
      return found;
    },
  };
  const step: Step<{ input: unknown }, RetrievalAnswerOutput> = {
    name: pattern.answer.name,
    kind: pattern.answer.kind,
    async run(i, ctx) {
      const out = AnswerSchema.parse(await pattern.answer.run(i as never, ctx));
      const best = Math.max(-1, ...[...hits.values()].map((h) => h.rank));
      if (best < pattern.minRank) {
        await ctx.audit("answer.escalated", { reason: hits.size ? "low_rank" : "no_passages", best });
        return { answer: I_DONT_KNOW, citations: [], escalated: true };
      }
      // Only passages a search returned may be cited (UX-04).
      const citations = out.citations.filter((c) => hits.has(c.id)).map((c) => ({ id: c.id, title: hits.get(c.id)!.title }));
      return { answer: out.answer, citations, escalated: false };
    },
  };
  return run(step, { input }, { key: "answer", round: 0, tools: [search as ToolDef<never, unknown>] });
}
