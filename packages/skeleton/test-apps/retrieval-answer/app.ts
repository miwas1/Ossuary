// ANS test app: search is a tool over Postgres full-text search; answers cite sources or say "I don't know".
import path from "node:path";
import { fileURLToPath } from "node:url";
import { AnswerSchema, defineApp, retrievalAnswer, type FakeScript, type Step } from "../../src/index.ts";

const dir = path.dirname(fileURLToPath(import.meta.url));

const answer: Step<{ input: { question: string } }, { answer: string; citations: { id: string; title?: string }[] }> = {
  name: "answer",
  kind: "model",
  async run({ input }, ctx) {
    const res = await ctx.loop({ system: "Answer from the documents. Search first, then reply as JSON with citations.", turn: [{ role: "user", content: input.question }] });
    return AnswerSchema.parse(JSON.parse(res.text));
  },
};

export const createApp = (models: unknown) => defineApp({ dir, models, pattern: retrievalAnswer({ answer }) });
export const input = { question: "What is the refund window?" };
export const documents = [
  { id: "doc-refunds", title: "Refund policy", body: "Refunds are accepted within 14 days of purchase with a receipt." },
  { id: "doc-shipping", title: "Shipping", body: "Orders ship in two working days inside Lagos." },
];
export const fake: FakeScript = (req) => {
  const turn = req.segments.filter((s) => s.kind === "turn");
  const result = turn.flatMap((s) => s.parts).find((p) => p.type === "tool_result");
  if (!result) {
    const q = turn.flatMap((s) => s.parts).find((p) => p.type === "text");
    return { kind: "tool_calls", calls: [{ id: "s1", name: "search", input: { query: q && q.type === "text" && q.text.includes("refund") ? "refund days" : "volcano insurance" } }] };
  }
  // Cite the real document and one made-up ID; the harness keeps only the real one.
  return { kind: "ok", text: JSON.stringify({ answer: "Within 14 days, with a receipt.", citations: [{ id: "doc-refunds" }, { id: "doc-invented" }] }) };
};
export const expectOutput = (out: unknown) => {
  const o = out as { answer: string; citations: { id: string; title: string }[]; escalated: boolean };
  return !o.escalated && o.citations.length === 1 && o.citations[0]!.id === "doc-refunds" && o.citations[0]!.title === "Refund policy";
};
