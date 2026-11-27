// The `plan` step: after each turn, on the mid tier and in the background, choose the next verified question
// (Requirement 13). The student never waits on it. A model may only pick among the candidates built in code, and a
// pick outside them, or any failure, falls back to the code's own choice.
import type { Step, TurnInput } from "@ossuary/skeleton";
import { candidates, fallbackMove, validateMove } from "../choose.ts";
import { deps } from "../deps.ts";
import { percent } from "../mastery.ts";
import { PLAN_SYSTEM } from "../prompts-session.ts";
import { MoveSchema, type Move } from "../session.ts";
import { getSession } from "../store/index.ts";
import { syllabi, topicByCode } from "../syllabus.ts";

export const plan: Step<TurnInput & { reply: string }, Move | null> = {
  name: "plan",
  kind: "model",
  async run(_input, ctx) {
    const d = await deps();
    const s = await getSession(await d.db(), ctx.taskId);
    if (!s || s.endedAt) return null;
    const bank = d.bank();
    const cands = candidates(bank, s.mastery, s.asked, s.topics);
    if (cands.length === 0) return null;
    const name = (code: string) => topicByCode(syllabi(), code)?.name ?? code;
    // Only mastery and bank facts go in: nothing a student typed.
    const brief = {
      mastery: s.topics.map((code) => ({ topic: name(code), attempts: s.mastery[code]?.attempts ?? 0, percent: percent(s.mastery[code]?.correct ?? 0, s.mastery[code]?.attempts ?? 0) })),
      candidates: cands.map((c) => ({ id: c.id, topic: name(c.topicCode), difficulty: c.difficulty, kind: c.kind })),
    };
    try {
      const r = await ctx.gateway.call({ system: PLAN_SYSTEM, turn: [{ role: "user", content: JSON.stringify(brief) }], schema: MoveSchema });
      const move = validateMove(r.value, cands);
      if (move) return move;
    } catch {
      // The planner is only a helper: the code's choice stands.
    }
    return fallbackMove(bank, s.mastery, s.asked, s.topics) ?? null;
  },
};
