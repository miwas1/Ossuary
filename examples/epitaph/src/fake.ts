// The scripted fake for provider=fake runs and tests: a short piece that names its subject, and a
// judge that passes it. It calls no model.
import { createFakeProvider } from "@ossuary/skeleton";

export const fakeOutput = (subject: string) => `For ${subject}: a short epitaph piece, written by the fake model.`;

export function fakeProvider() {
  return createFakeProvider((req) => {
    if (req.modelId.endsWith(":mid")) return { kind: "ok", text: JSON.stringify({ pass: true, score: 0.9, feedback: "Good." }) };
    const turn = req.segments.filter((s) => s.kind === "turn").flatMap((s) => s.parts.map((p) => (p.type === "text" ? p.text : ""))).join("\n");
    return { kind: "ok", text: fakeOutput(/Subject: ([^\n]*)/.exec(turn)?.[1]?.trim() || "something") };
  });
}
