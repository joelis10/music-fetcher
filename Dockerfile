# Nothing here depends on the processor, so it only has to be built once, on the machine's own.
FROM --platform=$BUILDPLATFORM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build && npm prune --omit=dev

FROM node:24-alpine
ENV NODE_ENV=production CACHE_DIR=/cache DATA_DIR=/data
RUN mkdir /cache /data && chown node:node /cache /data \
  && printf '#!/bin/sh\nexec node /app/server/cli.ts "$@"\n' > /usr/local/bin/app && chmod +x /usr/local/bin/app
WORKDIR /app
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/server ./server
COPY --from=build /app/shared ./shared
USER node
VOLUME /cache /data
EXPOSE 5056
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD wget -qO- "http://127.0.0.1:${PORT:-5056}/api/health" || exit 1
CMD ["node", "server/index.ts"]
