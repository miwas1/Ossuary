// Skills (INT-02): skills/<name>/SKILL.md with name and description front matter, a body under
// 5,000 tokens, served as MCP resources.
import { files } from "../runtime/files.ts";
import path from "node:path";
import { parse } from "yaml";
import { ManifestError } from "../errors.ts";

export interface Skill {
  name: string;
  description: string;
  body: string;
  text: string;
  uri: string;
}

export const MAX_SKILL_TOKENS = 5_000;

/** A size guide for Skill prose: about 2.5 UTF-8 bytes per token. Not the gateway's estimate, which never undercounts (D-133). */
const tokenEstimate = (text: string) => Math.ceil((Buffer.byteLength(text, "utf8") * 2) / 5);

export function parseSkill(folder: string, text: string, appId: string, file = `skills/${folder}/SKILL.md`): Skill {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  if (!m) throw new ManifestError(file, [{ path: "", message: "needs YAML front matter between --- lines (INT-02)" }]);
  let meta: unknown;
  try {
    meta = parse(m[1]!);
  } catch (err) {
    throw new ManifestError(file, [{ path: "front matter", message: (err as Error).message.split("\n")[0]! }]);
  }
  const { name, description } = (meta ?? {}) as { name?: unknown; description?: unknown };
  if (name !== folder) throw new ManifestError(file, [{ path: "name", message: `must equal the folder name "${folder}"` }]);
  if (typeof description !== "string" || !description.trim()) throw new ManifestError(file, [{ path: "description", message: "must say exactly when to use the Skill (INT-02)" }]);
  const body = m[2]!;
  const tokens = tokenEstimate(body);
  if (tokens > MAX_SKILL_TOKENS) throw new ManifestError(file, [{ path: "body", message: `is about ${tokens} tokens; keep it under ${MAX_SKILL_TOKENS} (INT-02)` }]);
  return { name: folder, description: description.trim(), body, text, uri: `skill://${appId}/${folder}` };
}

/** Every Skill in appDir/skills/, checked against product.yaml interfaces.skills. */
export function loadSkills(appDir: string, opts: { appId: string; declared?: readonly string[] }): Skill[] {
  const dir = path.join(appDir, "skills");
  const folders = files.existsSync(dir)
    ? files
        .readdirSync(dir, { withFileTypes: true })
        .filter((d) => d.isDirectory() && files.existsSync(path.join(dir, d.name, "SKILL.md")))
        .map((d) => d.name)
        .sort()
    : [];
  for (const name of opts.declared ?? []) {
    if (!folders.includes(name)) throw new ManifestError(`${opts.appId}/product.yaml`, [{ path: "interfaces.skills", message: `names "${name}", but skills/${name}/SKILL.md doesn't exist` }]);
  }
  return folders.map((f) => parseSkill(f, files.readFileSync(path.join(dir, f, "SKILL.md"), "utf8"), opts.appId));
}
