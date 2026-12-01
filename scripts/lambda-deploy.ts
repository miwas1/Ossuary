// pnpm --filter <app> lambda:deploy — uploads apps/<app>/.lambda (from lambda:package) as an AWS Lambda Web
// Function named ossuary-<app>, with the settings in apps/<app>/.env.lambda as its revision variables (D-180).
//
// Needs AWS CLI v2 with the lambda-web commands, signed in, with a region (AWS_REGION or the CLI's config).
//
// The package keeps pnpm's relative symlinks, which `aws lambda-web deploy` would skip, so the code goes up as a
// zip made here (zip -y stores links as links) and becomes a revision through create-web-function-revision.
// On the first run the function doesn't exist yet: `aws lambda-web deploy --create` makes it, its execution role,
// its deployment bucket and its `dev` endpoint, and the revision made here then replaces that first upload.
// Values never pass through a shell and only variable names are printed; the revision settings, which hold
// them, live in a mode-600 temporary file that is deleted at the end.
//
//   pnpm --filter exhume lambda:deploy
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseEnv } from "node:util";

const argv = process.argv.slice(2);
const arg = (name: string) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};

const appDir = path.resolve(arg("--app") ?? ".");
const app = path.basename(appDir);
const name = arg("--name") ?? `ossuary-${app}`;
const timeoutSeconds = Number(arg("--timeout") ?? 300);
const pkg = path.join(appDir, ".lambda");
const envFile = path.join(appDir, ".env.lambda");

function fail(message: string): never {
  console.error(`lambda:deploy: ${message}`);
  process.exit(1);
}

if (!fs.existsSync(path.join(pkg, "index.js"))) fail(`no package at apps/${app}/.lambda; run pnpm --filter ${app} lambda:package first`);
if (!fs.existsSync(envFile)) fail(`apps/${app}/.env.lambda is missing; copy apps/${app}/.env.lambda.example and fill it in`);

const vars = Object.fromEntries(Object.entries(parseEnv(fs.readFileSync(envFile, "utf8"))).filter(([, v]) => v !== undefined && v !== "")) as Record<string, string>;

// Lambda rejects a revision that sets one of these; the S3 store finds the role's credentials itself.
const RESERVED = /^(AWS_ACCESS_KEY|AWS_ACCESS_KEY_ID|AWS_SECRET_ACCESS_KEY|AWS_SECRET_KEY|AWS_SECURITY_TOKEN|AWS_SESSION_TOKEN|AWS_DEFAULT_REGION|AWS_REGION|AWS_LAMBDA_.*)$/;
const reserved = Object.keys(vars).filter((k) => RESERVED.test(k));
if (reserved.length) fail(`Lambda sets these itself and rejects them in .env.lambda: ${reserved.join(", ")}`);
const missing = ["DATABASE_URL", "WORKSPACE_SECRET", "OSSUARY_PROVIDER", "DAILY_SPEND_CAP_USD"].filter((k) => !vars[k]);
if (missing.length) fail(`apps/${app}/.env.lambda needs ${missing.join(", ")}`);
if (vars.BLOB_DRIVER && vars.BLOB_DRIVER !== "s3") fail(`BLOB_DRIVER must be s3 on Lambda (a Web Function's disk is gone when it scales down), not "${vars.BLOB_DRIVER}"`);
const environmentVariables = { NODE_ENV: "production", ...vars };

/** The parts of the lambda-web and s3api answers this script reads. */
interface AwsJson {
  revisions?: { revisionId: string; createdAt: string }[];
  revisionId?: string;
  state?: string;
  stateReason?: string;
  buildConfig?: { codeConfig: { s3Object: { bucket: string } } };
  serviceConfig?: { executionRoleArn: string; maxConcurrencyPerEnvironment?: number; telemetryConfig?: unknown };
  VersionId?: string;
  endpoints?: { endpointName: string; domainName?: string; revisionWeights?: { revisionId: string }[] }[];
}

/** Runs the AWS CLI with JSON output; never through a shell. */
function aws(args: string[], opts: { inherit?: boolean; allowFail?: boolean } = {}): { ok: boolean; json: AwsJson | undefined; stderr: string } {
  const r = spawnSync("aws", [...args, ...(opts.inherit ? [] : ["--output", "json"])], { encoding: "utf8", stdio: opts.inherit ? "inherit" : "pipe", maxBuffer: 64 * 1024 * 1024 });
  if (r.error) fail(`could not run the AWS CLI (${(r.error as NodeJS.ErrnoException).code ?? r.error.message}); install AWS CLI v2 and check aws lambda-web help`);
  const ok = r.status === 0;
  if (!ok && !opts.allowFail) fail(`aws ${args.slice(0, 2).join(" ")} failed: ${(r.stderr ?? "").trim().slice(0, 500)}`);
  let json: AwsJson | undefined;
  try {
    json = r.stdout ? (JSON.parse(r.stdout) as AwsJson) : undefined;
  } catch {
    // not JSON (an inherited run, or empty output)
  }
  return { ok, json, stderr: r.stderr ?? "" };
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `ossuary-${app}-lambda-`));
try {
  // 1. Make sure the function exists. The CLI's deploy creates it with its role, bucket and dev endpoint.
  const exists = aws(["lambda-web", "get-web-function", "--function-name", name], { allowFail: true }).ok;
  if (!exists) {
    console.log(`lambda:deploy: creating ${name} (execution role, deployment bucket and dev endpoint) with aws lambda-web deploy`);
    const created = aws(
      ["lambda-web", "deploy", "--name", name, "--code", pkg, "--runtime", "nodejs24.x", "--include-hidden-files", "--timeout-seconds", String(timeoutSeconds), "--create", "--no-wait"],
      { inherit: true, allowFail: true },
    );
    if (!created.ok) fail("aws lambda-web deploy could not create the function");
  }

  // 2. The current revision names the execution role, the deployment bucket and the log settings to keep.
  const revisions = aws(["lambda-web", "list-web-function-revisions", "--function-name", name]).json?.revisions ?? [];
  const latest = [...revisions].sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))[0];
  if (!latest) fail(`${name} has no revision to take the role and bucket from`);
  const current = aws(["lambda-web", "get-web-function-revision", "--function-name", name, "--revision-id", latest.revisionId]).json;
  const bucket = current?.buildConfig?.codeConfig.s3Object.bucket;
  const service = current?.serviceConfig;
  if (!bucket || !service) fail(`${name}'s latest revision names no deployment bucket or execution role`);

  // 3. Zip the package with its links stored as links, and upload it.
  const zip = path.join(tmp, "package.zip");
  const zipped = spawnSync("zip", ["-q", "-r", "-y", zip, "."], { cwd: pkg, stdio: "inherit" });
  if (zipped.error || zipped.status !== 0) fail("zip failed (is zip installed?)");
  const key = `lambda-web/${name}/${new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z")}-ossuary.zip`;
  console.log(`lambda:deploy: uploading ${(fs.statSync(zip).size / 1024 / 1024).toFixed(0)} MB to s3://${bucket}/${key}`);
  const put = aws(["s3api", "put-object", "--bucket", bucket, "--key", key, "--body", zip]).json;

  // 4. A new revision: this code, and the settings from .env.lambda. The dev endpoint serves it once it is active.
  const serviceConfig = {
    executionRoleArn: service.executionRoleArn,
    timeoutSeconds,
    ...(service.maxConcurrencyPerEnvironment ? { maxConcurrencyPerEnvironment: service.maxConcurrencyPerEnvironment } : {}),
    ...(service.telemetryConfig ? { telemetryConfig: service.telemetryConfig } : {}),
    environmentVariables,
  };
  const buildConfig = { codeConfig: { s3Object: { bucket, key, ...(put?.VersionId ? { versionId: put.VersionId } : {}) } }, runtimeConfig: { runtime: "nodejs24.x" } };
  const serviceFile = path.join(tmp, "service.json");
  fs.writeFileSync(serviceFile, JSON.stringify(serviceConfig), { mode: 0o600 });
  console.log(`lambda:deploy: new revision of ${name} with ${Object.keys(environmentVariables).sort().join(", ")}`);
  const revision = aws(["lambda-web", "create-web-function-revision", "--function-name", name, "--build-config", JSON.stringify(buildConfig), "--service-config", `file://${serviceFile}`]).json;
  const revisionId = revision?.revisionId;
  if (!revisionId) fail("create-web-function-revision returned no revision id");

  console.log(`lambda:deploy: waiting for ${revisionId} to become active`);
  const waited = aws(["lambda-web", "wait", "web-function-revision-active", "--function-name", name, "--revision-id", revisionId], { inherit: true, allowFail: true });
  const state = aws(["lambda-web", "get-web-function-revision", "--function-name", name, "--revision-id", revisionId]).json;
  if (!waited.ok || state?.state !== "Active") fail(`revision ${revisionId} is ${state?.state ?? "unknown"}: ${state?.stateReason ?? ""}`);

  aws(["lambda-web", "wait", "web-function-endpoint-updated", "--function-name", name, "--endpoint-name", "dev"], { inherit: true, allowFail: true });
  const endpoint = (aws(["lambda-web", "list-web-function-endpoints", "--function-name", name]).json?.endpoints ?? []).find((e) => e.endpointName === "dev");
  const serving = endpoint?.revisionWeights?.map((w) => w.revisionId).join(", ");
  console.log(`lambda:deploy: ${name} revision ${revisionId} is active; dev serves ${serving ?? "unknown"}`);
  if (endpoint?.domainName) console.log(`https://${endpoint.domainName}`);
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
