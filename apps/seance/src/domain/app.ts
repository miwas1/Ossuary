// Séance's App definition (CNV-A0-R2): the realtime-split pattern. `respond` answers inside the turn on the
// small tier and streams; `plan` runs afterwards on the mid tier and saves the next move for the next turn
// (HAR-09). This is the scaffold's minimum. Spec 05 builds the real examiner on it: the question bank, marking
// in code, mastery, the guards and the scorecard.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineApp, realtimeSplit, type Step, type TurnInput } from "@ossuary/skeleton";
const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
/**
 * Said first, in code, so it can't be left out or reworded by a model (P5-1). Spec 05, group 4 wires it in as
 * the first turn of every session, in text and in voice.
 */
export const OPENING_LINE = "Hello, I'm the Spectral Examiner, an AI. This is practice only, so nothing here is shared with anyone. Shall we begin?";
const respond: Step<TurnInput, string> = {
  name: "respond",
  kind: "model",
  async run({ transcript, move }, ctx) {
    let text = "";
    const system = `You are the Spectral Examiner, an AI exam practice tutor for WAEC and JAMB students. Next move: ${JSON.stringify(move)}`;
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
export function createApp(opts: { models?: unknown } = {}) {
  return defineApp({ dir: APP_DIR, pattern: realtimeSplit({ respond, plan }), ...(opts.models === undefined ? {} : { models: opts.models }) });
}
