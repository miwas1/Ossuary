// Where Séance's data folder is: `SEANCE_DATA_DIR` if set, else next to the app's source, else under the working
// folder (a standalone Next build runs from the app's folder). I/O only: no logic.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { files } from "@ossuary/skeleton";

export function dataDir(env: NodeJS.ProcessEnv = process.env): string {
  if (env.SEANCE_DATA_DIR) return path.resolve(env.SEANCE_DATA_DIR);
  const beside = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../data");
  if (files.existsSync(beside)) return beside;
  for (const c of [path.join(process.cwd(), "data"), path.join(process.cwd(), "apps/seance/data")]) if (files.existsSync(c)) return c;
  return beside;
}
