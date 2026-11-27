// Exhume's MCP tools (requirement 24), beside the four standard ones: compare_quotes (as `run`, with the result
// inline), get_comparison, and draft_clarification (a preview and an approval link; it never sends).
import { createTask, type AppServer, type McpAppTool } from "@ossuary/skeleton";
import { z } from "zod";
import type { Analysis } from "./analysis.ts";
import { draftEmail } from "./clarify-flow.ts";
import { deps } from "./deps.ts";
import { ComparisonInput } from "./schemas.ts";
import { getComparison, getComparisonByTask } from "./store/index.ts";

const Supplier = z.object({ supplierId: z.string(), supplier: z.string(), totalKobo: z.number(), complete: z.boolean(), missing: z.array(z.string()), injectionSignals: z.number() });
const Summary = z.object({
  comparisonId: z.string(),
  status: z.string(),
  ranking: z.array(Supplier),
  flags: z.array(z.object({ supplierId: z.string(), kind: z.string(), detail: z.string() })),
  shortlist: z.record(z.string(), z.string()),
  note: z.string(),
});
const NOTE = "Figures are in kobo (100 kobo = 1 naira). Every figure on the Comparison screen cites its source. Rates are the workspace's demo rates unless edited.";
function summarise(id: string, status: string, a: Analysis, shortlist: Record<string, string>): z.infer<typeof Summary> {
  return {
    comparisonId: id,
    status,
    ranking: a.suppliers.map((s) => ({ supplierId: s.supplierId, supplier: s.supplier, totalKobo: s.totalKobo, complete: s.complete, missing: s.missing, injectionSignals: s.injectionSignals.length })),
    flags: a.flags.map((f) => ({ supplierId: f.supplierId, kind: f.kind, detail: f.detail })),
    shortlist,
    note: NOTE,
  };
}

export function exhumeTools(getServer: () => AppServer): Record<string, McpAppTool> {
  return {
    compare_quotes: {
      description: "Compare 2 to 6 supplier quotes (PDF, .eml, .xlsx or .csv, as base64) into one landed-cost ranking in naira, each figure cited. Runs the whole pipeline and returns the result.",
      input: ComparisonInput as unknown as z.ZodObject<z.ZodRawShape>,
      output: Summary,
      async run(input, ctx) {
        const server = getServer();
        const { taskId } = await createTask(server.app, { db: ctx.db, input, workspaceId: ctx.workspaceId, actingFor: ctx.caller });
        const res = await server.app.runTask({ taskId, db: await server.db(), gateway: server.gateway() });
        const row = await getComparisonByTask(ctx.db, ctx.workspaceId, taskId);
        if (res.status !== "completed" || !row?.result) throw new Error(`the comparison ended ${res.status}`);
        return summarise(row.id, row.status, row.result as Analysis, row.shortlist);
      },
    } as McpAppTool,
    get_comparison: {
      description: "Read a finished comparison by ID: the ranking, flags, missing charges and shortlist.",
      input: z.object({ comparisonId: z.string().min(1).max(100) }),
      output: Summary,
      async run(input: { comparisonId: string }, ctx) {
        const row = await getComparison(ctx.db, ctx.workspaceId, input.comparisonId);
        if (!row?.result) throw new Error("no such comparison in this workspace");
        return summarise(row.id, row.status, row.result as Analysis, row.shortlist);
      },
    } as McpAppTool,
    draft_clarification: {
      description: "Draft a clarification email to one supplier about the figures it left out. Returns a preview and an approval link. It never sends: a person approves in the app, and the email goes to a demo outbox only.",
      input: z.object({ comparisonId: z.string().min(1).max(100), supplierId: z.string().min(1).max(40) }),
      output: z.object({ status: z.literal("drafted"), sent: z.literal(false), preview: z.object({ to: z.string().nullable(), subject: z.string(), body: z.string() }), asks: z.array(z.string()), approvalUrl: z.string(), note: z.string() }),
      async run(input: { comparisonId: string; supplierId: string }, ctx) {
        await deps();
        const draft = await draftEmail(getServer(), ctx.workspaceId, input.comparisonId, input.supplierId);
        return { status: "drafted" as const, sent: false as const, preview: { to: draft.to, subject: draft.subject, body: draft.body }, asks: draft.asks, approvalUrl: `/outbox?draft=${encodeURIComponent(draft.id)}`, note: "Open the approval link to review and approve. Nothing is sent until a person approves, and approved drafts go to a demo outbox only." };
      },
    } as McpAppTool,
  };
}
