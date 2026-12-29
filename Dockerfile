# One image: API, worker, web UI and Chromium for PDFs.
# Dependencies are plain JavaScript, so the build stage runs on the builder's own CPU.
FROM --platform=$BUILDPLATFORM node:22-alpine AS build
RUN corepack enable && corepack prepare pnpm@9.15.0 --activate
WORKDIR /src
COPY pnpm-workspace.yaml package.json pnpm-lock.yaml ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY packages/core/package.json packages/core/
COPY packages/cli/package.json packages/cli/
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm --filter @visiblehound/api build \
 && pnpm --filter @visiblehound/web build \
 && pnpm --filter @visiblehound/api deploy --prod /out

FROM node:22-alpine
RUN apk add --no-cache chromium font-wqy-zenhei tini
WORKDIR /app
# Chromium's own sandbox needs privileges a container does not have. It only ever
# renders our script-free reports, as an unprivileged user.
ENV NODE_ENV=production PORT=8080 DATA_DIR=/data WEB_DIR=/app/web CHROME_PATH=/usr/bin/chromium-browser CHROME_NO_SANDBOX=1
COPY --from=build /out/package.json ./
COPY --from=build /out/node_modules ./node_modules
COPY --from=build /out/dist ./dist
COPY --from=build /src/apps/web/dist ./web
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 8080
HEALTHCHECK --interval=15s --timeout=5s --start-period=60s CMD wget -qO- http://127.0.0.1:8080/healthz || exit 1
ENTRYPOINT ["tini", "--"]
CMD ["node", "dist/main.js"]
