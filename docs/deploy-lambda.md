# Deploying Exhume and Séance to AWS Lambda Web Functions

A Lambda Web Function runs an ordinary Node HTTP server, so each app deploys from the same `next build`
standalone output the Dockerfile uses (D-180). Each app is its own Web Function with its own settings file, and
neither needs the other to be deployed. Render, Docker and Cloudflare Workers still work as before.

## What runs where

| | Lambda Web Functions |
| --- | --- |
| Server | the Next.js standalone server, started by the package's `index.js` on the address in `AWS_LAMBDA_HTTP_ENDPOINT` |
| Platform | Node.js 24 on Arm64 Linux, 2 vCPUs and 2 GB per execution environment, scaled to zero when idle |
| Database | Postgres from `DATABASE_URL` (Neon, Supabase, or RDS reachable from the function) |
| Background jobs | the skeleton's worker loop inside the long-lived server process, as on Node. A job cut off when an environment scales down is picked up again by the next request's sweep |
| Uploads (Exhume) | Amazon S3 (`BLOB_DRIVER=s3`), signed with the function's execution role |
| Settings | revision variables from `apps/<app>/.env.lambda`, encrypted at rest by Lambda |

## What you need

- An AWS account, and AWS CLI v2 recent enough to have the Web Functions commands (`aws lambda-web help`;
  `aws update` brings an official install up to date). Sign in and pick a region: `aws configure` or
  `aws sso login`, then `export AWS_REGION=<region>`.
- A Postgres 16 database reachable from the internet, such as Neon. Note its pooled connection URL.
- `pnpm install` at the repo root. `pnpm-workspace.yaml` also installs sharp's Linux Arm64 binaries, which
  `lambda:package` copies into the package.

## One-time setup

1. **Migrations.** From the repo root, once per database:
   ```bash
   DATABASE_URL='postgres://…' pnpm db:migrate
   ```
2. **An S3 bucket for Exhume's uploads** (Séance stores no files):
   ```bash
   aws s3api create-bucket --bucket <your-exhume-bucket> --region "$AWS_REGION" \
     --create-bucket-configuration LocationConstraint="$AWS_REGION"   # leave this line out in us-east-1
   aws s3api put-public-access-block --bucket <your-exhume-bucket> \
     --public-access-block-configuration BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true
   ```
   Put its name in `S3_BUCKET` and its region in `S3_REGION`, and leave the S3 keys empty: the app signs with
   the function's execution role. After the first deploy has created that role, let it use the bucket and
   nothing else:
   ```bash
   aws iam put-role-policy --role-name awscli-lambdaweb-ossuary-exhume --policy-name exhume-uploads-bucket-only \
     --policy-document '{"Version":"2012-10-17","Statement":[
       {"Effect":"Allow","Action":["s3:GetObject","s3:PutObject","s3:DeleteObject"],"Resource":"arn:aws:s3:::<your-exhume-bucket>/*"},
       {"Effect":"Allow","Action":"s3:ListBucket","Resource":"arn:aws:s3:::<your-exhume-bucket>"}]}'
   ```
   A new policy can take a minute to apply; an upload in that minute fails with a blob error in the log.
   Keys of your own (`S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`) still work and take precedence, for R2 or MinIO.
3. **Each app's settings.** Copy `apps/<app>/.env.lambda.example` to `apps/<app>/.env.lambda` and fill it in.
   Git ignores it, and the package never contains a `.env` file.

## Deploy one app

```bash
pnpm --filter exhume lambda:package    # next build, then apps/exhume/.lambda (about 110 MB, 40 MB zipped)
pnpm --filter exhume lambda:deploy     # a new revision of ossuary-exhume
```

The same two commands with `seance` deploy Séance (about 100 MB). `lambda:deploy`:
- refuses to run without `.env.lambda`, without `DATABASE_URL`, `WORKSPACE_SECRET`, `OSSUARY_PROVIDER` or
  `DAILY_SPEND_CAP_USD`, with a name Lambda reserves (`AWS_*`), or with a `BLOB_DRIVER` other than `s3`;
- on the first run, creates the function with `aws lambda-web deploy --create`: its execution role
  (`awscli-lambdaweb-ossuary-<app>`), the deployment bucket and a `dev` endpoint;
- zips the package with its symlinks stored as links (pnpm's links are relative and stay inside the package;
  `aws lambda-web deploy` would skip them and leave modules missing), uploads it to the deployment bucket, and
  creates a revision with `create-web-function-revision`: this code, the existing role and log settings, a
  300-second request timeout, and every non-empty line of `.env.lambda` as its variables (only names are
  printed; a variable removed from the file is gone from the next revision);
- waits for the revision to become active and prints the `dev` endpoint, which serves it from then on.

The URL (`https://<id>.<shard>.lambda-web.<region>.on.aws`) stays the same across deploys.

## After the first deploy

- Exhume: put the endpoint URL in `PUBLIC_URL` in `.env.lambda` and deploy again, so MCP approval links are
  absolute.
- Séance: point the ElevenLabs agent's Custom LLM at `https://<seance-url>/api/voice/v1`, with
  `VOICE_LLM_SECRET` as its secret.

## Check it

- `https://<url>/api/health` answers `{"status":"ok", …, "db":"postgres"}`; a 503 names what is missing.
- Exhume: "Try a sample" reaches *needs review* within about half a minute; an uploaded quote appears in the bucket.
- Séance: a practice session from the lobby shows its turns on `/bones`.
- Logs: the Lambda console's Web Functions page, or CloudWatch Logs.

## Try the package locally first

```bash
cd apps/exhume/.lambda
AWS_LAMBDA_HTTP_ENDPOINT=127.0.0.1:3999 OSSUARY_PROVIDER=fake OSSUARY_ALLOW_MEMORY_DB=true node index.js
```
Then open `http://127.0.0.1:3999`. This runs on your machine's CPU; only Lambda itself runs the Arm64 sharp
build, which resizes photographed quotes.
