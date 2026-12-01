// pnpm --filter <app> lambda:deploy — uploads apps/<app>/.lambda (from lambda:package) as an AWS Lambda Web
// Function named ossuary-<app>, with the settings in apps/<app>/.env.lambda as its revision variables (D-180).
//
// Runs `aws lambda-web deploy` (AWS CLI v2 with the lambda-web commands, signed in, region set). The first run
// asks you to confirm creating the function and its `dev` endpoint, and creates an execution role and a
// deployment bucket unless you pass --execution-role-arn or --bucket-name after `--`. Values are handed to the
// CLI directly, never through a shell, and only the variable names are printed.
//
//   pnpm --filter exhume lambda:deploy
//   pnpm --filter exhume lambda:deploy -- --execution-role-arn arn:aws:iam::<account>:role/ossuary-exhume
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { parseEnv } from "node:util";

const argv = process.argv.slice(2);
const dash = argv.indexOf("--");
const own = dash >= 0 ? argv.slice(0, dash) : argv;
const passThrough = dash >= 0 ? argv.slice(dash + 1) : [];
const arg = (name: string) => {
  const i = own.indexOf(name);
  return i >= 0 ? own[i + 1] : undefined;
};

const appDir = path.resolve(arg("--app") ?? ".");
const app = path.basename(appDir);
const name = arg("--name") ?? `ossuary-${app}`;
const pkg = path.join(appDir, ".lambda");
const envFile = path.join(appDir, ".env.lambda");

if (!fs.existsSync(pkg)) {
  console.error(`lambda:deploy: no package at apps/${app}/.lambda; run pnpm --filter ${app} lambda:package first`);
  process.exit(1);
}
if (!fs.existsSync(envFile)) {
  console.error(`lambda:deploy: apps/${app}/.env.lambda is missing; copy apps/${app}/.env.lambda.example and fill it in`);
  process.exit(1);
}

const vars = Object.fromEntries(Object.entries(parseEnv(fs.readFileSync(envFile, "utf8"))).filter(([, v]) => v !== undefined && v !== "")) as Record<string, string>;

// Lambda rejects a revision that sets one of these, and the S3 store reads the role's AWS_* credentials itself.
const RESERVED = /^(AWS_ACCESS_KEY|AWS_ACCESS_KEY_ID|AWS_SECRET_ACCESS_KEY|AWS_SECRET_KEY|AWS_SECURITY_TOKEN|AWS_SESSION_TOKEN|AWS_DEFAULT_REGION|AWS_REGION|AWS_LAMBDA_.*)$/;
const reserved = Object.keys(vars).filter((k) => RESERVED.test(k));
if (reserved.length) {
  console.error(`lambda:deploy: Lambda sets these itself and rejects them in .env.lambda: ${reserved.join(", ")}`);
  process.exit(1);
}
const required = ["DATABASE_URL", "WORKSPACE_SECRET", "OSSUARY_PROVIDER", "DAILY_SPEND_CAP_USD"];
const missing = required.filter((k) => !vars[k]);
if (missing.length) {
  console.error(`lambda:deploy: apps/${app}/.env.lambda needs ${missing.join(", ")}`);
  process.exit(1);
}
if (vars.BLOB_DRIVER && vars.BLOB_DRIVER !== "s3") {
  console.error(`lambda:deploy: BLOB_DRIVER must be s3 on Lambda (a Web Function's disk is gone when it scales down), not "${vars.BLOB_DRIVER}"`);
  process.exit(1);
}

const env = { NODE_ENV: "production", ...vars };

const args = [
  "lambda-web",
  "deploy",
  "--name",
  name,
  "--code",
  pkg,
  "--runtime",
  "nodejs24.x",
  // pnpm keeps packages under node_modules/.pnpm, a hidden folder the CLI would otherwise leave out.
  "--include-hidden-files",
  // An upload or a voice reply can outlast the 30-second default; jobs run in the background either way.
  "--timeout-seconds",
  arg("--timeout") ?? "300",
  ...Object.entries(env).flatMap(([k, v]) => ["--env", `${k}=${v}`]),
  ...passThrough,
];

console.log(`lambda:deploy: ${name} from apps/${app}/.lambda with ${Object.keys(env).sort().join(", ")}`);
const run = spawnSync("aws", args, { stdio: "inherit" });
if (run.error) {
  console.error(`lambda:deploy: could not run the AWS CLI (${(run.error as NodeJS.ErrnoException).code ?? run.error.message}); install AWS CLI v2 and check aws lambda-web help`);
  process.exit(1);
}
process.exit(run.status ?? 1);
