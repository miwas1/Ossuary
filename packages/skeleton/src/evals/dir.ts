// The one evals folder an app may use. The threshold guard hook, `pnpm thresholds:check` and
// `pnpm evals:check` protect `evals/thresholds.yaml` and `evals/tasks/` by path, so product.yaml may not
// point `evals.dir` anywhere else: a renamed folder would hold bars and tasks nothing guards (D-05, D-32).
import { parse } from "yaml";

/** The spellings of `evals.dir` that product.yaml accepts. */
export const EVALS_DIRS = ["./evals", "evals"] as const;

export function isGuardedEvalsDir(dir: unknown): boolean {
  return typeof dir === "string" && (EVALS_DIRS as readonly string[]).includes(dir);
}

export interface EvalsDirProblem {
  file: string;
  message: string;
}

/**
 * Check product.yaml files (repo path → text) for an `evals.dir` the guards don't cover. Fails closed:
 * a file that doesn't parse, or has no `evals.dir`, is a problem too.
 */
export function evalsDirProblems(files: Iterable<readonly [string, string]>): EvalsDirProblem[] {
  const out: EvalsDirProblem[] = [];
  for (const [file, text] of files) {
    let doc: unknown;
    try {
      doc = parse(text);
    } catch (err) {
      out.push({ file, message: `can't read evals.dir: ${(err as Error).message.split("\n")[0]}` });
      continue;
    }
    const evals = doc && typeof doc === "object" ? (doc as Record<string, unknown>).evals : undefined;
    const dir = evals && typeof evals === "object" ? (evals as Record<string, unknown>).dir : undefined;
    if (!isGuardedEvalsDir(dir)) {
      out.push({ file, message: `evals.dir is ${JSON.stringify(dir ?? null)}; it must be ./evals, the only folder the threshold and task guards protect` });
    }
  }
  return out.sort((a, b) => a.file.localeCompare(b.file));
}

/** Whether a repo path is an app manifest. */
export function isProductFile(path: string): boolean {
  return /(^|\/)product\.yaml$/.test(path);
}
