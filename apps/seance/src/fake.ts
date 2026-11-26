// The scripted fake for provider=fake runs and tests: a short reply that shows which next move the turn was given.
import { createFakeProvider, type FakeScript } from "@ossuary/skeleton";
export const script: FakeScript = (req) => {
  const system = req.segments.find((s) => s.kind === "system")?.parts.map((p) => (p.type === "text" ? p.text : "")).join("") ?? "";
  if (system.startsWith("Plan")) return { kind: "ok", text: JSON.stringify({ ask: "What is the powers rule for indices?" }) };
  return { kind: "ok", text: system.includes("powers rule") ? "Good effort. Next: what is the powers rule for indices?" : "Hello, I'm the Spectral Examiner, an AI. Shall we begin?" };
};
export function fakeProvider() {
  return createFakeProvider(script);
}
