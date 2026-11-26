// How the eval runner builds Echo (D-99): the app, and its scripted fake for provider=fake runs.
import { defineEvalSet } from "@ossuary/skeleton";
import { createEchoApp } from "../src/domain/app.ts";
import { echoFakeProvider } from "../src/fake.ts";

export default defineEvalSet({ app: (opts) => createEchoApp(opts), fakeProvider: () => echoFakeProvider() });
