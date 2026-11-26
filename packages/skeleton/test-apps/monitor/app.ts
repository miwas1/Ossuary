// MON test app: score each event, compare with the threshold in code, escalate only what is above it.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { defineApp, monitor, type FakeScript, type Step } from "../../src/index.ts";

const dir = path.dirname(fileURLToPath(import.meta.url));
type Event = { id: string; text: string };
export const alerts: string[][] = [];

const score: Step<Event, number> = {
  name: "score",
  kind: "model",
  async run(event, ctx) {
    return (await ctx.gateway.call({ system: "Score how urgent this event is, 0 to 1.", turn: [{ role: "user", content: event.text }], schema: z.object({ score: z.number().min(0).max(1) }) })).value.score;
  },
};
const escalate: Step<Event[], { alerted: string[] }> = {
  name: "escalate",
  kind: "action",
  reversible: false,
  external: true,
  async run(events) {
    alerts.push(events.map((e) => e.id));
    return { alerted: events.map((e) => e.id) };
  },
};

export const createApp = (models: unknown) => defineApp({ dir, models, pattern: monitor({ score, threshold: 0.7, escalate }) });
export const input = { events: [{ id: "e1", text: "disk 99% full" }, { id: "e2", text: "routine backup ok" }, { id: "e3", text: "payment API down" }] };
export const fake: FakeScript = (req) => {
  const text = req.segments.filter((s) => s.kind === "turn").flatMap((s) => s.parts).map((p) => (p.type === "text" ? p.text : "")).join("");
  return { kind: "ok", text: JSON.stringify({ score: /full|down/.test(text) ? 0.9 : 0.1 }) };
};
export const expectOutput = (out: unknown) => {
  const o = out as { events: { escalated: boolean }[]; escalation: { alerted: string[] } };
  return o.events.filter((e) => e.escalated).length === 2 && o.escalation.alerted.join(",") === "e1,e3";
};
