// The scripted fake for provider=fake runs, evals and tests. It answers `extract` with the perfect extraction the
// quote generator wrote beside each fixture, found by the document's hash, and answers `verify` by supporting
// every figure. A document that isn't a fixture gets a client error, so a fake run can't invent an extraction.
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { createFakeProvider, type FakeScript, type ProviderRequest } from "@ossuary/skeleton";
import { APP_DIR } from "./domain/app.ts";

const FIXTURES = path.join(APP_DIR, "fixtures");
let index: Map<string, string> | undefined;
function fixtureIndex(): Map<string, string> {
  if (index) return index;
  index = new Map();
  const walk = (dir: string) => {
    for (const e of fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }) : []) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (!e.name.endsWith(".json") && fs.existsSync(`${p}.extract.json`)) index!.set(createHash("sha256").update(fs.readFileSync(p)).digest("hex").slice(0, 12), `${p}.extract.json`);
    }
  };
  walk(FIXTURES);
  return index;
}
const textOf = (req: ProviderRequest, kind: "system" | "turn") =>
  req.segments.filter((s) => s.kind === kind).flatMap((s) => s.parts.map((p) => (p.type === "text" ? p.text : ""))).join("\n");

export const script: FakeScript = (req) => {
  const system = textOf(req, "system");
  const turn = textOf(req, "turn");
  if (system.includes("You check whether quoted figures")) {
    const items = JSON.parse(turn.slice(turn.indexOf("["), turn.lastIndexOf("]") + 1) || "[]") as { id: string }[];
    return { kind: "ok", text: JSON.stringify({ data: { results: items.map((i) => ({ id: i.id, supported: true })) }, injection_signals: [] }) };
  }
  const id = /Document id: ([0-9a-f]{12})/.exec(turn)?.[1];
  const file = id ? fixtureIndex().get(id) : undefined;
  if (!file) return { kind: "client" };
  const { injection_signals, ...data } = JSON.parse(fs.readFileSync(file, "utf8")) as { injection_signals: string[] };
  return { kind: "ok", text: JSON.stringify({ data, injection_signals }) };
};
export const fakeProvider = () => createFakeProvider(script);
