# Epitaph: multi-stage build of Next.js standalone output, run as a non-root user (D-35).
# Build from the repo root: docker build -f examples/epitaph/Dockerfile .
FROM node:24-slim AS base
RUN corepack enable
WORKDIR /repo

FROM base AS build
COPY . .
RUN pnpm install --frozen-lockfile --filter epitaph... && pnpm --filter epitaph build

FROM node:24-slim AS run
ENV NODE_ENV=production PORT=3010 HOSTNAME=0.0.0.0
WORKDIR /app
COPY --from=build --chown=node:node /repo/examples/epitaph/.next/standalone ./
COPY --from=build --chown=node:node /repo/examples/epitaph/.next/static ./examples/epitaph/.next/static
USER node
EXPOSE 3010
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "examples/epitaph/server.js"]
