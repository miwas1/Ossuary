# Exhume: multi-stage build of Next.js standalone output, run as a non-root user (D-35).
# Build from the repo root: docker build -f apps/exhume/Dockerfile .
FROM node:24-slim AS base
RUN corepack enable
WORKDIR /repo

FROM base AS build
COPY . .
RUN pnpm install --frozen-lockfile --filter exhume... && pnpm --filter exhume build

FROM node:24-slim AS run
ENV NODE_ENV=production PORT=3001 HOSTNAME=0.0.0.0
WORKDIR /app
COPY --from=build --chown=node:node /repo/apps/exhume/.next/standalone ./
COPY --from=build --chown=node:node /repo/apps/exhume/.next/static ./apps/exhume/.next/static
# The demo comparisons are built from these fixtures, with no model call.
COPY --from=build --chown=node:node /repo/apps/exhume/fixtures ./apps/exhume/fixtures
USER node
EXPOSE 3001
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "apps/exhume/server.js"]
