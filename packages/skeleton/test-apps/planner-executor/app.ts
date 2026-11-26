// AGT test app: plan, execute with the tool loop against a sandbox, then a separate check of the final state.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { defineApp, plannerExecutor, VerdictSchema, type FakeScript, type Step, type ToolDef, type Verdict } from "../../src/index.ts";

const dir = path.dirname(fileURLToPath(import.meta.url));
/** The sandbox the agent acts on, per task. */
export const sandbox = new Map<string, string[]>();

const addItem: ToolDef<{ item: string }, { items: string[] }> = {
  name: "add_item",
  description: "Add an item to the shopping list.",
  input: z.object({ item: z.string().min(1) }),
  privileged: true,
  action: {
    reversible: true,
    summary: ({ item }) => `add ${item} to the list`,
    async undo({ item }, ctx) {
      sandbox.set(ctx.taskId, (sandbox.get(ctx.taskId) ?? []).filter((i) => i !== item));
    },
  },
  // Idempotent, because a resumed step replays its calls (HAR-07).
  async run({ item }, ctx) {
    const list = sandbox.get(ctx.taskId) ?? [];
    if (!list.includes(item)) list.push(item);
    sandbox.set(ctx.taskId, list);
    return { items: [...list] };
  },
};

const plan: Step<{ input: { goal: string } }, { items: string[] }> = {
  name: "plan",
  kind: "model",
  async run({ input }, ctx) {
    return JSON.parse((await ctx.gateway.call({ system: "Plan the list.", turn: [{ role: "user", content: input.goal }] })).text) as { items: string[] };
  },
};
const execute: Step<{ plan: { items: string[] } }, { items: string[]; turns: number }> = {
  name: "execute",
  kind: "model",
  async run({ plan: p }, ctx) {
    const res = await ctx.loop({ system: "Add each planned item with add_item, then say done.", turn: [{ role: "user", content: JSON.stringify(p) }] });
    return { items: sandbox.get(ctx.taskId) ?? [], turns: res.turns };
  },
};
const check: Step<{ plan: { items: string[] }; state: { items: string[] } }, Verdict> = {
  name: "check",
  kind: "model",
  async run({ plan: p, state }, ctx) {
    // The final state is checked, not the path taken (EVAL-02).
    const missing = p.items.filter((i) => !state.items.includes(i));
    if (missing.length) return { pass: false, score: 0, feedback: `missing ${missing.join(", ")}` };
    return (await ctx.gateway.call({ system: "Check the list.", turn: [{ role: "user", content: JSON.stringify(state) }], schema: VerdictSchema })).value;
  },
};

export const createApp = (models: unknown) => defineApp({ dir, models, tools: [addItem], pattern: plannerExecutor({ plan, execute, check }) });
export const input = { goal: "bread and milk" };
export const fake: FakeScript = (req) => {
  const sys = req.segments.find((s) => s.kind === "system")?.parts.map((p) => (p.type === "text" ? p.text : "")).join("") ?? "";
  if (sys.startsWith("Plan")) return { kind: "ok", text: JSON.stringify({ items: ["bread", "milk"] }) };
  if (sys.startsWith("Check")) return { kind: "ok", text: JSON.stringify({ pass: true, score: 1, feedback: "all there" }) };
  const answered = req.segments.some((s) => s.parts.some((p) => p.type === "tool_result"));
  return answered
    ? { kind: "ok", text: "done" }
    : { kind: "tool_calls", calls: [{ id: "c1", name: "add_item", input: { item: "bread" } }, { id: "c2", name: "add_item", input: { item: "milk" } }] };
};
export const expectOutput = (out: unknown) => {
  const o = out as { accepted: boolean; state: { items: string[] } };
  return o.accepted && o.state.items.join(",") === "bread,milk";
};
