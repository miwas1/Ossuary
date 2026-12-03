// Séance's App definition (CNV-A0-R2): the realtime-split pattern. `respond` answers inside the turn on the small
// tier and streams; `plan` runs afterwards on the mid tier and saves the next move; `scorecard` is the judge,
// run on demand after a session on a model that served none of its turns (HAR-09, HAR-02, D-148). `grade` is the
// pattern's task step: MCP `run` and the evals use it to mark a finished set of answers (D-167).
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineApp, realtimeSplit, redact, type Step, type TranscriptMessage } from "@ossuary/skeleton";
import { guidance } from "./crisis.ts";
import { readHelplines } from "./deps.ts";
import { redactStudentText, screenSentence } from "./personal.ts";
import { grade } from "./steps/grade.ts";
import { plan } from "./steps/plan.ts";
import { respond } from "./steps/respond.ts";
import { scorecardStep } from "./steps/scorecard.ts";

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

export { OPENING_LINE } from "./opening.ts";

function redactTranscript({ role, content }: TranscriptMessage): string {
  if (role === "user") return redactStudentText(content);
  // Keep the published helplines in the examiner's fixed crisis reply when a student reopens the room.
  if (content.includes("These services can help:")) {
    const help = guidance(readHelplines()).text;
    if (content.endsWith(help)) return redact(content.slice(0, -help.length)) + help;
  }
  return redact(content);
}

export function createApp(opts: { models?: unknown } = {}) {
  return defineApp({
    dir: APP_DIR,
    // A model sentence that asks for a personal detail, or holds a phone number or email, is never spoken (P5-3).
    pattern: realtimeSplit({ respond, plan, evaluate: scorecardStep as unknown as Step<never, unknown>, task: grade as unknown as Step<never, unknown>, screen: screenSentence, redactTranscript }),
    ...(opts.models === undefined ? {} : { models: opts.models }),
  });
}
