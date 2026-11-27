// Exhume's MCP tools (requirement 24), beside the four standard ones: compare_quotes (as `run`, with the result
// inline), get_comparison, and draft_clarification (a preview and an approval link; it never sends).
// An MCP caller has its own workspace (`mcp:<caller>`), apart from any browser's, with the same 10-a-day cap.
// Messages meant for the caller are McpToolErrors; anything else reaches it as its class only.
import { McpToolError, claimDailyTaskSlot, createTask, type AppServer, type McpAppTool } from "@ossuary/skeleton";
import { z } from "zod";
import type { Analysis } from "./analysis.ts";
import { foreignBlobKeys } from "./api.ts";
import { ClarifyError, draftEmail, type DraftLinks } from "./clarify-flow.ts";
import { deps } from "./deps.ts";
import { ComparisonInput } from "./schemas.ts";
import { getComparison, getComparisonByTask } from "./store/index.ts";

/** What the tools need from the server beyond the skeleton's AppServer (see server.ts). */
export interface ToolServer extends AppServer {
  /** Signs the approval links; undefined when there is no secret to sign with. */
  readonly links: DraftLinks | undefined;
  /** The site's public address, so an approval link can be absolute; undefined gives a path. */
  readonly publicUrl: string | undefined;
  /** On the fake provider: whether the scripted model can read these bytes (only the bundled quotes). Undefined when live. */
  readonly canRead: ((bytes: Uint8Array) => boolean) | undefined;
}

const MAX_BASE64 = Math.ceil((10 * 1024 * 1024 * 4) / 3) + 8;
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
const OWN_WORKSPACE = "MCP calls have their own workspace, one per MCP key, apart from the browser's: a comparison made in the browser can't be read here. Compare the quotes with compare_quotes instead.";

export function exhumeTools(getServer: () => ToolServer): Record<string, McpAppTool> {
  return {
    compare_quotes: {
      description: "Compare 2 to 6 supplier quotes (PDF, .eml, .xlsx or .csv, as base64) into one landed-cost ranking in naira, each figure cited. Runs the whole pipeline and returns the result. Counts toward the caller's 10 comparisons a day.",
      input: ComparisonInput as unknown as z.ZodObject<z.ZodRawShape>,
      output: Summary,
      async run(raw, ctx) {
        const server = getServer();
        const input = ComparisonInput.parse(raw);
        // An MCP caller has no uploads of its own: it sends the files themselves.
        if (foreignBlobKeys(input, ctx.workspaceId).length > 0) throw new McpToolError("send each quote as base64; stored uploads belong to the browser workspace that made them");
        for (const f of input.files) {
          if ("base64" in f && f.base64.length > MAX_BASE64) throw new McpToolError(`${f.name}: the file is over the limit of 10 MB`);
          if ("base64" in f && server.canRead && !server.canRead(new Uint8Array(Buffer.from(f.base64, "base64")))) {
            throw new McpToolError(`${f.name}: this server runs without a live model, so it can only read the sample quotes`);
          }
        }
        const cap = server.app.product.limits.max_tasks_per_workspace_per_day ?? 50;
        const slot = await claimDailyTaskSlot(ctx.db, { appId: server.app.id, workspaceId: ctx.workspaceId, cap });
        if (!slot.ok) throw new McpToolError(`this MCP caller has reached its cap of ${slot.cap} comparisons a day`);
        const { taskId } = await createTask(server.app, { db: ctx.db, input, workspaceId: ctx.workspaceId, actingFor: ctx.caller });
        const res = await server.app.runTask({ taskId, db: await server.db(), gateway: server.gateway() });
        const row = await getComparisonByTask(ctx.db, ctx.workspaceId, taskId);
        if (res.status !== "completed" || !row?.result) throw new McpToolError(`the comparison ended ${res.status}`);
        return summarise(row.id, row.status, row.result as Analysis, row.shortlist);
      },
    } as McpAppTool,
    get_comparison: {
      description: "Read a finished comparison by ID: the ranking, flags, missing charges and shortlist. Only comparisons made over MCP with the same key can be read.",
      input: z.object({ comparisonId: z.string().min(1).max(100) }),
      output: Summary,
      async run(input: { comparisonId: string }, ctx) {
        const row = await getComparison(ctx.db, ctx.workspaceId, input.comparisonId);
        if (!row) throw new McpToolError(`no comparison ${input.comparisonId} in this MCP workspace. ${OWN_WORKSPACE}`);
        if (!row.result) throw new McpToolError(`comparison ${input.comparisonId} hasn't finished`);
        return summarise(row.id, row.status, row.result as Analysis, row.shortlist);
      },
    } as McpAppTool,
    draft_clarification: {
      description: "Draft a clarification email to one supplier about the figures it left out. Returns a preview and an approval link. It never sends: a person opens the link, then approves or rejects, and an approved email goes to a demo outbox only. The link works for that one draft and expires after a day.",
      input: z.object({ comparisonId: z.string().min(1).max(100), supplierId: z.string().min(1).max(40) }),
      output: z.object({ status: z.enum(["drafted", "delivered_to_demo_outbox", "rejected", "approved"]), sent: z.literal(false), preview: z.object({ to: z.string().nullable(), subject: z.string(), body: z.string() }), asks: z.array(z.string()), approvalUrl: z.string().nullable(), expiresAt: z.string().nullable(), note: z.string() }),
      async run(input: { comparisonId: string; supplierId: string }, ctx) {
        const server = getServer();
        await deps();
        if (!(await getComparison(ctx.db, ctx.workspaceId, input.comparisonId))) throw new McpToolError(`no comparison ${input.comparisonId} in this MCP workspace. ${OWN_WORKSPACE}`);
        const draft = await draftEmail(server, ctx.workspaceId, input.comparisonId, input.supplierId).catch((err: unknown) => {
          throw err instanceof ClarifyError ? new McpToolError(err.message) : err;
        });
        const link = server.links?.sign({ id: draft.id, workspaceId: ctx.workspaceId });
        const approvalUrl = link ? `${server.publicUrl ?? ""}/draft/${link.token}` : null;
        return {
          status: draft.status,
          sent: false as const,
          preview: { to: draft.to, subject: draft.subject, body: draft.body },
          asks: draft.asks,
          approvalUrl,
          expiresAt: link?.expiresAt ?? null,
          note: approvalUrl
            ? `Open the approval link in a browser to review the draft and approve or reject it. ${server.publicUrl ? "" : "The link is a path on the Exhume site. "}Nothing is sent until a person approves, and approved drafts go to a demo outbox only.`
            : "This server has no WORKSPACE_SECRET, so it can't sign an approval link. Nothing is sent.",
        };
      },
    } as McpAppTool,
  };
}
