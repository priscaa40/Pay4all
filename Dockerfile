FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-fund --no-audit
COPY tsconfig.server.json server.ts ./
COPY server/ server/
COPY api/ api/
COPY cursor/ cursor/
RUN npm run server:build && npm prune --omit=dev --no-fund --no-audit

FROM node:24-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/server-dist ./server-dist
COPY package.json ./
COPY deployments/testnet.json ./deployments/testnet.json
USER node
CMD ["node", "server-dist/server/index.js"]
