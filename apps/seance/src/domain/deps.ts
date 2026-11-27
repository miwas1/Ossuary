// What the steps and routes need from outside: a database, the question bank, the helplines file and the clock.
// The server binds its own; a run with nothing bound (the eval runner, a unit test) gets an in-memory database and
// the bank for the current provider mode. Steps never read process.env or open files for themselves.
import fs from "node:fs";
import path from "node:path";
import { createDb, type DbHandle } from "@ossuary/skeleton";
import { bank as loadedBank, bankMode, type Bank } from "./bank.ts";
import { HelplinesSchema, type Helplines } from "./crisis.ts";
import { dataDir } from "./paths.ts";
import { ensureSchema } from "./store/index.ts";

export interface Deps {
  db(): Promise<Pick<DbHandle, "execute">>;
  bank(): Bank;
  /** `data/helplines.json`, read each time so a person's edit shows without a restart. A missing or bad file is an empty list. */
  helplines(): Helplines;
  /** Demo mode: a 5 minute cap per session and 3 sessions a day per workspace. On unless DEMO_MODE is "false". */
  demo: boolean;
  now(): Date;
}

export function readHelplines(dir: string = dataDir()): Helplines {
  try {
    const parsed = HelplinesSchema.safeParse(JSON.parse(fs.readFileSync(path.join(dir, "helplines.json"), "utf8")));
    return parsed.success ? parsed.data : { lines: [] };
  } catch {
    return { lines: [] };
  }
}

export const demoFromEnv = (env: NodeJS.ProcessEnv = process.env) => env.DEMO_MODE !== "false";

let bound: Deps | undefined;
let fallback: Promise<Deps> | undefined;
const ready = new WeakSet<object>();

export function bindDeps(d: Deps): void {
  bound = d;
}

export function defaultDeps(env: NodeJS.ProcessEnv = process.env): Omit<Deps, "db"> {
  return { bank: () => loadedBank(bankMode(env)), helplines: () => readHelplines(), demo: demoFromEnv(env), now: () => new Date() };
}

export async function deps(): Promise<Deps> {
  const d =
    bound ??
    (await (fallback ??= (async () => {
      const handle = await createDb("pglite://memory");
      await handle.migrate();
      return { db: async () => handle, ...defaultDeps() } satisfies Deps;
    })()));
  const db = await d.db();
  if (!ready.has(db)) {
    await ensureSchema(db);
    ready.add(db);
  }
  return d;
}
