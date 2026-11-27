// How the eval runner builds this app (D-99): the app, and its scripted fake for provider=fake runs. Eval tasks name
// their quotes as fixtures, so the runner points the app at this app's fixtures folder. Each completed comparison is
// also graded by evals/graders/exhume.ts (citation presence, quote in review, the automatic shortlist), whose
// findings a task reads under output.graded (task 10.1).
import path from "node:path";
import { defineEvalSet } from "@ossuary/skeleton";
import { createApp } from "../src/domain/app.ts";
import { fakeProvider } from "../src/fake.ts";
import { withGraders } from "./graders/exhume.ts";

process.env.EXHUME_FIXTURES_DIR ??= path.resolve(import.meta.dirname, "../fixtures");
export default defineEvalSet({ app: (opts) => withGraders(createApp(opts)), fakeProvider });
