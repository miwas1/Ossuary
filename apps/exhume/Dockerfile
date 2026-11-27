# Exhume: multi-stage build of Next.js standalone output, run as a non-root user (D-35).
# Build from the repo root: docker build -f apps/exhume/Dockerfile .
# Dockerfile.dockerignore (beside this file) keeps the held-out eval set, gold labels and eval tasks out of the
# build context, so they can't reach the image. next.config.ts traces the files the server reads at run time
# (the skeleton's migrations, models.yaml, product.yaml, the demo and sample fixtures) into the standalone output.
FROM node:24-slim AS base
RUN corepack enable
WORKDIR /repo

FROM base AS build
COPY . .
RUN pnpm install --frozen-lockfile --filter exhume... && pnpm --filter exhume build

FROM node:24-slim AS run
# Set DATABASE_URL (Postgres) when you run the image: without it the server reports unhealthy rather than keep
# comparisons in memory (OSSUARY_ALLOW_MEMORY_DB=true allows that for a throwaway demo). Uploaded quotes go to
# BLOB_DIR, a folder the node user owns, or to S3 with BLOB_DRIVER=s3.
ENV NODE_ENV=production PORT=3001 HOSTNAME=0.0.0.0 BLOB_DIR=/app/data/blobs
WORKDIR /app
RUN mkdir -p /app/data/blobs && chown -R node:node /app
COPY --from=build --chown=node:node /repo/apps/exhume/.next/standalone ./
COPY --from=build --chown=node:node /repo/apps/exhume/.next/static ./apps/exhume/.next/static
USER node
EXPOSE 3001
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "apps/exhume/server.js"]
