// Exhume's App definition (EXT-A2-R2): a fixed pipeline. The only model steps are extract (Haiku, in quarantine)
// and verify (Sonnet, the judge); everything that decides a number, a rank or an action is code.
//   ingest (code) -> extract (model) -> verify (judge) -> analyse (code) -> shortlist (action, undoable)
// The clarification email is not a step: waiting for an approval would hide the finished comparison, so it is a
// separate approved action (D-147, src/domain/clarify-flow.ts).
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineApp, pipeline } from "@ossuary/skeleton";
import { analyseStep, extract, ingest, shortlistStep, verify } from "./steps.ts";

export const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export function createApp(opts: { models?: unknown } = {}) {
  return defineApp({ dir: APP_DIR, pattern: pipeline([ingest, extract, verify, analyseStep, shortlistStep]), ...(opts.models === undefined ? {} : { models: opts.models }) });
}
