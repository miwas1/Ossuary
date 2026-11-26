# Seance: multi-stage build of Next.js standalone output, run as a non-root user (D-35).
# Build from the repo root: docker build -f apps/seance/Dockerfile .
FROM node:24-slim AS base
RUN corepack enable
WORKDIR /repo

FROM base AS build
COPY . .
RUN pnpm install --frozen-lockfile --filter seance... && pnpm --filter seance build

FROM node:24-slim AS run
ENV NODE_ENV=production PORT=3002 HOSTNAME=0.0.0.0
WORKDIR /app
COPY --from=build --chown=node:node /repo/apps/seance/.next/standalone ./
COPY --from=build --chown=node:node /repo/apps/seance/.next/static ./apps/seance/.next/static
USER node
EXPOSE 3002
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "apps/seance/server.js"]
