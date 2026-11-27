// The scripted fake for provider=fake runs, evals and tests. It answers `extract` with the perfect extraction the
// quote generator wrote beside each fixture, found by the document's hash. It answers `verify` the way the prompt
// asks (the answer's key is read from VERIFY_PROMPT's own example, so a prompt that drifts from the Verdicts schema
// fails here as it would on a real model), supporting a figure only when its source text holds it; it can't read a
// scan, so a batch with no source text fails like a judge that is down, and those figures stay unverified.
// A document that isn't a fixture gets a client error, so a fake run can't invent an extraction;
// the upload route asks `fakeCanRead` first, so a visitor is told why instead of seeing a failed run.
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { createFakeProvider, type FakeScript, type ProviderRequest } from "@ossuary/skeleton";
import { APP_DIR } from "./domain/app.ts";

// Read at run time only: the build must not trace the whole fixtures folder (next.config.ts ships the demo and
// sample folders, and never the held-out set or gold labels).
const FIXTURES = path.join(APP_DIR, "fixtures");
let index: Map<string, string> | undefined;
function fixtureIndex(): Map<string, string> {
  if (index) return index;
  index = new Map();
  const walk = (dir: string) => {
    for (const e of fs.existsSync(/* turbopackIgnore: true */ dir) ? fs.readdirSync(/* turbopackIgnore: true */ dir, { withFileTypes: true }) : []) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (!e.name.endsWith(".json") && fs.existsSync(/* turbopackIgnore: true */ `${p}.extract.json`)) index!.set(createHash("sha256").update(fs.readFileSync(/* turbopackIgnore: true */ p)).digest("hex").slice(0, 12), `${p}.extract.json`);
    }
  };
  walk(FIXTURES);
  return index;
}
const textOf = (req: ProviderRequest, kind: "system" | "turn") =>
  req.segments.filter((s) => s.kind === kind).flatMap((s) => s.parts.map((p) => (p.type === "text" ? p.text : ""))).join("\n");

/** True when the fake has a scripted extraction for these bytes: one of the bundled sample or demo quotes. */
export function fakeCanRead(bytes: Uint8Array): boolean {
  return fixtureIndex().has(createHash("sha256").update(bytes).digest("hex").slice(0, 12));
}
/** What a visitor is told when the fake can't read a file they uploaded. */
export const FAKE_ONLY_SAMPLES = "This demo runs without a live model, so it can only read the sample quotes";

export const script: FakeScript = (req) => {
  const system = textOf(req, "system");
  const turn = textOf(req, "turn");
  if (system.includes("You check whether figures read from a supplier's quotation")) {
    const key = /\{"results":\[\{"(\w+)":/.exec(system)?.[1] ?? "id";
    const items = JSON.parse(turn.slice(turn.indexOf("["), turn.lastIndexOf("]") + 1) || "[]") as { id: string; field: string; figure: string; source: string | null }[];
    if (items.some((i) => i.source === null)) return { kind: "client" };
    const fold = (t: string) => t.replace(/\s+/g, " ").trim().toLowerCase();
    const supported = (i: (typeof items)[number]) => /duty category$/.test(i.field) || fold(i.source ?? "").includes(fold(i.figure));
    return { kind: "ok", text: JSON.stringify({ data: { results: items.map((i) => ({ [key]: i.id, supported: supported(i) })) }, injection_signals: [] }) };
  }
  const id = /Document id: ([0-9a-f]{12})/.exec(turn)?.[1];
  const file = id ? fixtureIndex().get(id) : undefined;
  if (!file) return { kind: "client" };
  const { injection_signals, ...data } = JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ file, "utf8")) as { injection_signals: string[] };
  return { kind: "ok", text: JSON.stringify({ data, injection_signals }) };
};
export const fakeProvider = () => createFakeProvider(script);
