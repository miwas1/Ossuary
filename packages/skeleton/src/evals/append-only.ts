// Eval tasks are append-only (D-32): between two commits, a task file may be added, never changed,
// moved or deleted. A move shows up as a delete of the old path.
export interface TaskFileViolation {
  path: string;
  kind: "changed" | "deleted";
}

/** Violations between two maps of task-file path → content hash, sorted by path. */
export function appendOnlyViolations(base: ReadonlyMap<string, string>, head: ReadonlyMap<string, string>): TaskFileViolation[] {
  const out: TaskFileViolation[] = [];
  for (const [path, hash] of [...base.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const now = head.get(path);
    if (now === undefined) out.push({ path, kind: "deleted" });
    else if (now !== hash) out.push({ path, kind: "changed" });
  }
  return out;
}

/** Whether a repo path is an eval task file. */
export function isTaskFile(path: string): boolean {
  return /(^|\/)evals\/tasks\/.+/.test(path) && !path.endsWith("/.gitkeep");
}
