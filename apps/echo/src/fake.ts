// The scripted fake for `--fake` runs, provider=fake evals and tests: an epitaph that names the
// subject it was given, and a judge that passes it. It calls no model and costs nothing real.
import { createFakeProvider } from "@ossuary/skeleton";

export const fakeEpitaph = (topic: string) => `Here lies ${topic}, faithful to the very last.`;
export const FAKE_EPITAPH = fakeEpitaph("a lighthouse keeper");

/** The subject from the generate step's turn ("Subject: <topic>"). */
function subjectOf(text: string): string {
  return /Subject: ([^\n]*)/.exec(text)?.[1]?.trim() || "someone";
}

export function echoFakeProvider() {
  return createFakeProvider((req) => {
    if (req.modelId.endsWith(":mid")) return { kind: "ok", text: JSON.stringify({ pass: true, score: 0.9, feedback: "Carve it." }) };
    const turn = req.segments.filter((s) => s.kind === "turn").flatMap((s) => s.parts.map((p) => (p.type === "text" ? p.text : ""))).join("\n");
    return { kind: "ok", text: fakeEpitaph(subjectOf(turn)) };
  });
}
