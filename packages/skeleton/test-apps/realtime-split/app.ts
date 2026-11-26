// CNV test app: respond streams a reply in the turn using the saved next move; plan saves the next move afterwards.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineApp, realtimeSplit, type FakeScript, type Step, type TurnInput } from "../../src/index.ts";

const dir = path.dirname(fileURLToPath(import.meta.url));

const respond: Step<TurnInput, string> = {
  name: "respond",
  kind: "model",
  async run({ transcript, move }, ctx) {
    let text = "";
    const system = `Interview the candidate. Next move: ${JSON.stringify(move)}`;
    for await (const item of ctx.gateway.stream({ system, turn: transcript })) if (item.type === "done") text = item.text;
    return text;
  },
};
const plan: Step<TurnInput & { reply: string }, { ask: string }> = {
  name: "plan",
  kind: "model",
  async run({ transcript, turn }, ctx) {
    const res = await ctx.gateway.call({ system: "Plan the next question as JSON.", turn: [{ role: "user", content: `turn ${turn}: ${transcript.length} messages` }] });
    return JSON.parse(res.text) as { ask: string };
  },
};

export const createApp = (models: unknown) => defineApp({ dir, models, pattern: realtimeSplit({ respond, plan }) });
export const fake: FakeScript = (req) => {
  const system = req.segments.find((s) => s.kind === "system")?.parts.map((p) => (p.type === "text" ? p.text : "")).join("") ?? "";
  if (system.startsWith("Plan")) return { kind: "ok", text: JSON.stringify({ ask: "a time you fixed a bug" }) };
  // The reply shows which next move the turn was given.
  return { kind: "ok", text: system.includes("a time you fixed a bug") ? "Tell me about a time you fixed a bug. Take your time." : "Hello, I'm an AI interviewer. Shall we begin?" };
};
