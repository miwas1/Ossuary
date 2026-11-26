// How the eval runner builds this app (D-99): the app, and its scripted fake for provider=fake runs.
import { defineEvalSet } from "@ossuary/skeleton";
import { createApp } from "../src/domain/app.ts";
import { fakeProvider } from "../src/fake.ts";

export default defineEvalSet({ app: (opts) => createApp(opts), fakeProvider });
