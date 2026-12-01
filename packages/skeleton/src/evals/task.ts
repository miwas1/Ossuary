// Eval task files: one task per YAML file under <evals.dir>/tasks/<set>/ (EVAL-01, D-32, D-87).
import fs from "node:fs";
import path from "node:path";
import { parse } from "yaml";
import { z } from "zod";
import { ManifestError } from "../errors.ts";
import { toIssues } from "../manifest/schemas.ts";

const path_ = z.string().min(1);

export const ExpectationSchema = z.discriminatedUnion("grader", [
  z.strictObject({ grader: z.literal("exact"), path: path_, value: z.json() }),
  z.strictObject({ grader: z.literal("numeric"), path: path_, value: z.number(), tolerance: z.number().nonnegative().default(0) }),
  z.strictObject({ grader: z.literal("regex"), path: path_, pattern: z.string().min(1), flags: z.string().regex(/^[imsu]*$/).optional(), negate: z.boolean().optional() }),
  z.strictObject({
    grader: z.literal("fields"),
    path: path_,
    value: z.record(z.string(), z.json()),
    tolerance: z.record(z.string(), z.number().nonnegative()).optional(),
  }),
  z.strictObject({ grader: z.literal("rubric"), path: path_, rubric: z.string().min(1).optional(), rubric_file: z.string().min(1).optional() }).refine(
    (e) => (e.rubric === undefined) !== (e.rubric_file === undefined),
    "a rubric expectation needs exactly one of rubric or rubric_file",
  ),
]);

export const EvalTaskSchema = z.strictObject({
  id: z.string().regex(/^[a-z0-9][a-z0-9_-]*$/, "ids are lowercase, digits, - and _"),
  description: z.string().optional(),
  tags: z.array(z.string()).optional(),
  /** Who checked the gold answer, by role (for example "procurement officer"): an expert label (framework §3.4). */
  labelled_by: z.string().trim().min(1).optional(),
  input: z.json(),
  expect: z.array(ExpectationSchema).min(1, "a task needs at least one expectation"),
});

export type Expectation = z.infer<typeof ExpectationSchema>;
export type EvalTask = z.infer<typeof EvalTaskSchema>;

/** The tasks of one set, sorted by file name. An app without the set gets an empty list. */
export function loadEvalTasks(appDir: string, set: string, evalsDir = "./evals"): EvalTask[] {
  const dir = path.join(appDir, evalsDir, "tasks", set);
  if (!fs.existsSync(dir)) return [];
  const files = fs.readdirSync(dir).filter((f) => f.endsWith(".yaml")).sort();
  const seen = new Map<string, string>();
  return files.map((file) => {
    const label = path.join(path.basename(appDir), evalsDir, "tasks", set, file);
    let raw: unknown;
    try {
      raw = parse(fs.readFileSync(path.join(dir, file), "utf8"));
    } catch (err) {
      throw new ManifestError(label, [{ path: "", message: `YAML error: ${(err as Error).message.split("\n")[0]}` }]);
    }
    const parsed = EvalTaskSchema.safeParse(raw);
    if (!parsed.success) throw new ManifestError(label, toIssues(parsed.error));
    const stem = file.slice(0, -".yaml".length);
    if (parsed.data.id !== stem) throw new ManifestError(label, [{ path: "id", message: `must equal the file name "${stem}" (D-87)` }]);
    if (seen.has(parsed.data.id)) throw new ManifestError(label, [{ path: "id", message: `duplicates ${seen.get(parsed.data.id)}` }]);
    seen.set(parsed.data.id, file);
    return parsed.data;
  });
}

/** The sets an app has: the folder names under <evals.dir>/tasks/. */
export function evalSets(appDir: string, evalsDir = "./evals"): string[] {
  const dir = path.join(appDir, evalsDir, "tasks");
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();
}
