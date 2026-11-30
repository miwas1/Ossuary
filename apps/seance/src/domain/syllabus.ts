// The syllabus topic lists (names, codes and source URLs only). I/O: reads data/syllabus/*.json.
import path from "node:path";
import { dataDir } from "./paths.ts";
import { SyllabusSchema, type Exam, type Subject, type Syllabus, type Topic } from "./schemas.ts";
import { files } from "@ossuary/skeleton";

export class SyllabusError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SyllabusError";
  }
}

export function loadSyllabi(dir: string = dataDir()): Syllabus[] {
  const folder = path.join(dir, "syllabus");
  if (!files.existsSync(folder)) throw new SyllabusError(`no syllabus folder at ${folder}`);
  return files
    .readdirSync(folder)
    .filter((f) => f.endsWith(".json"))
    .sort()
    .map((f) => {
      const parsed = SyllabusSchema.safeParse(JSON.parse(files.readFileSync(path.join(folder, f), "utf8")));
      if (!parsed.success) throw new SyllabusError(`${f}: ${parsed.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("; ")}`);
      const s = parsed.data;
      if (f !== `${s.exam}-${s.subject}.json`) throw new SyllabusError(`${f} should be named ${s.exam}-${s.subject}.json`);
      for (const t of s.topics) if (!t.code.startsWith(`${s.exam.toUpperCase()}-`)) throw new SyllabusError(`${f}: topic ${t.code} does not belong to ${s.exam}`);
      return s;
    });
}

let cached: Syllabus[] | undefined;
export const syllabi = (): Syllabus[] => (cached ??= loadSyllabi());

export const syllabusFor = (all: readonly Syllabus[], exam: Exam, subject: Subject) => all.find((s) => s.exam === exam && s.subject === subject);
export const topicByCode = (all: readonly Syllabus[], code: string): Topic | undefined => all.flatMap((s) => s.topics).find((t) => t.code === code);
