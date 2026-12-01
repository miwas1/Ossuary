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
| Uploads (Exhume) | Amazon S3 (`BLOB_DRIVER=s3`), with an IAM user's keys or the function's execution role |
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
   Then give the app keys for it: an IAM user whose only policy allows `s3:GetObject`, `s3:PutObject`,
   `s3:DeleteObject` on `arn:aws:s3:::<bucket>/*` and `s3:ListBucket` on `arn:aws:s3:::<bucket>`. Put its access key
   in `S3_ACCESS_KEY_ID` and `S3_SECRET_ACCESS_KEY`. Or leave those empty and attach the same policy to the
   function's execution role (`awscli-lambdaweb-ossuary-exhume`, created on the first deploy): the S3 store then
   signs with the role's credentials, if the runtime provides them as `AWS_*` variables.
3. **Each app's settings.** Copy `apps/<app>/.env.lambda.example` to `apps/<app>/.env.lambda` and fill it in.
   Git ignores it, and the deploy command never uploads `.env` files.

## Deploy one app

```bash
pnpm --filter exhume lambda:package    # next build, then apps/exhume/.lambda (about 140 MB unzipped)
pnpm --filter exhume lambda:deploy     # aws lambda-web deploy --name ossuary-exhume …
```

The same two commands with `seance` deploy Séance. `lambda:deploy`:
- refuses to run without `.env.lambda`, without `DATABASE_URL`, `WORKSPACE_SECRET`, `OSSUARY_PROVIDER` or
  `DAILY_SPEND_CAP_USD`, with a name Lambda reserves (`AWS_*`), or with a `BLOB_DRIVER` other than `s3`;
- sends every non-empty line as a revision variable, prints only the names, and sets a 300-second request
  timeout;
- on the first run asks you to press Enter to create the function, its execution role, its deployment bucket
  and a `dev` endpoint, then prints the endpoint URL (`https://<id>.<shard>.lambda-web.<region>.on.aws`).

Pass any other `aws lambda-web deploy` option after `--`, for example an existing role:
`pnpm --filter exhume lambda:deploy -- --execution-role-arn arn:aws:iam::<account>:role/<role>`.

A later deploy makes a new revision, and the `dev` endpoint switches to it once it is active; the URL stays the
same. A variable deleted from `.env.lambda` stays on the function until you run
`aws lambda-web deploy --name ossuary-<app> --unset-env NAME`.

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
