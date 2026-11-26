// Feature: 02-skeleton-complete, Property 4: Below A3, an irreversible action never runs without an approval record
import { sql } from "drizzle-orm";
import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { DbHandle } from "../db/client.ts";
import { fakeModelRegister } from "../gateway/fake.ts";
import { defineApp } from "../harness/define-app.ts";
import { pipeline } from "../harness/pipeline.ts";
import type { Step } from "../harness/types.ts";
import { fakeGateway, memDb, tempApp } from "../harness/__tests__/helpers.ts";
import { decideApproval } from "./approval.ts";

interface ActionShape {
  reversible: boolean;
  external: boolean;
}

const actionArb = fc.record({ reversible: fc.boolean(), external: fc.boolean() });

describe("Property 4: the approval gate below A3", () => {
  let db: DbHandle;
  beforeAll(async () => {
    db = await memDb();
  }, 60_000);
  afterAll(() => db.close());

  const dirs = new Map<string, string>();
  const dirFor = (autonomy: string) => {
    if (!dirs.has(autonomy)) dirs.set(autonomy, tempApp({ code: `EXT-${autonomy}-R1`, routing: { noop: { kind: "code" } }, ...(autonomy === "A0" ? { release: 0.5 } : {}) }));
    return dirs.get(autonomy)!;
  };

  it("runs an irreversible action only once its record is approved", { timeout: 300_000 }, async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom("A1", "A2"),
        fc.array(actionArb, { minLength: 1, maxLength: 4 }),
        fc.array(fc.constantFrom<"approved" | "rejected" | "leave">("approved", "rejected", "leave"), { minLength: 4, maxLength: 4 }),
        async (autonomy, shapes, decisions) => {
          const executed: { name: string; irreversible: boolean; status: string | undefined }[] = [];
          let taskId = "";
          const steps: Step<unknown, unknown>[] = shapes.map((a: ActionShape, i) => ({
            name: `act${i}`,
            kind: "action",
            reversible: a.reversible,
            external: a.external,
            run: async () => {
              // What the approvals table says at the moment the action runs.
              const rows = await db.execute(sql`select status from bones.approvals where task_id = ${taskId} and step = ${`${i}:act${i}`}`);
              executed.push({ name: `act${i}`, irreversible: !a.reversible || a.external, status: rows[0]?.status as string | undefined });
              return i;
            },
            undo: async () => {},
          }));
          const app = defineApp({ dir: dirFor(autonomy), pattern: pipeline(steps), models: fakeModelRegister() });
          const { gateway } = fakeGateway([]);
          let res = await app.runTask({ db, gateway });
          taskId = res.taskId;
          // Decide pending approvals one at a time, resuming after each, until the task ends.
          for (const decision of decisions) {
            if (res.status !== "waiting") break;
            if (decision === "leave") {
              res = await app.runTask({ db, gateway, taskId }); // resuming without a decision runs nothing new
              expect(res.status).toBe("waiting");
              continue;
            }
            await decideApproval(db, { id: res.approval!.id, decision, decidedBy: "tester" });
            res = await app.runTask({ db, gateway, taskId });
          }
          for (const e of executed) if (e.irreversible) expect(e.status, e.name).toBe("approved");
          const blocked = await db.execute(sql`select step from bones.approvals where task_id = ${taskId} and status in ('pending', 'rejected', 'forbidden')`);
          const ranSteps = new Set(executed.map((e) => e.name));
          for (const b of blocked) expect(ranSteps.has(String(b.step).split(":")[1]!)).toBe(false);
        },
      ),
      { numRuns: 100 },
    );
  });

  it("at A0, no action of any kind runs and every attempt is recorded forbidden", { timeout: 120_000 }, async () => {
    await fc.assert(
      fc.asyncProperty(actionArb, async (a) => {
        let ran = false;
        // A0 apps can't define action steps, so a code step asks the gate directly.
        const step: Step<unknown, unknown> = {
          name: "noop",
          kind: "code",
          async run(_i, ctx) {
            const out = await ctx.approve({ name: "act", summary: "act", ...a });
            if (out.status === "approved" || out.status === "auto") ran = true;
            return out.status;
          },
        };
        const app = defineApp({ dir: dirFor("A0"), pattern: pipeline([step]), models: fakeModelRegister() });
        const res = await app.runTask({ db, gateway: fakeGateway([]).gateway });
        expect(res.output).toBe("forbidden");
        expect(ran).toBe(false);
      }),
      { numRuns: 100 },
    );
  });
});
