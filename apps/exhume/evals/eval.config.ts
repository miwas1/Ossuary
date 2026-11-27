// How the eval runner builds this app (D-99): the app, and its scripted fake for provider=fake runs. Eval tasks name
// their quotes as fixtures, so the runner points the app at this app's fixtures folder.
import path from "node:path";
import { defineEvalSet } from "@ossuary/skeleton";
import { createApp } from "../src/domain/app.ts";
import { fakeProvider } from "../src/fake.ts";

process.env.EXHUME_FIXTURES_DIR ??= path.resolve(import.meta.dirname, "../fixtures");
export default defineEvalSet({ app: (opts) => createApp(opts), fakeProvider });
