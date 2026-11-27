// How the eval runner builds this app (D-99): the app, and its scripted fake for provider=fake runs. A Séance task is
// a whole practice, so the app is wrapped by evals/graders/seance.ts, which drives simulated students through the same
// code a browser does and reports what the graders found under `output` (spec 05, group 10, D-169). On the fake
// provider (the runner passes the fake models) the bank serves its placeholder questions; live, only real ones.
import { defineEvalSet } from "@ossuary/skeleton";
import { createApp } from "../src/domain/app.ts";
import { fakeProvider } from "../src/fake.ts";
import { withSimulatedStudents } from "./graders/seance.ts";

export default defineEvalSet({ app: (opts) => withSimulatedStudents(createApp(opts), opts.models === undefined ? "live" : "fake"), fakeProvider });
