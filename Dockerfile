FROM --platform=$BUILDPLATFORM oven/bun:1.4.2-slim@sha256:cb3bbbb08e13a4a2ff400f24c7a2a1d5efa83f6ef8544d52d95a519631e2fc61 AS dependencies
ARG TARGETARCH
WORKDIR /app
COPY package.json bun.lock ./
COPY client/package.json client/
COPY server/package.json server/
RUN case "$TARGETARCH" in amd64) cpu=x64 ;; *) cpu="$TARGETARCH" ;; esac \
  && bun install --frozen-lockfile --production --ignore-scripts --filter fnporch-server --os linux --cpu "$cpu" \
  && mv "$(find node_modules -path '*workerd-linux*/bin/workerd' -type f)" /workerd

FROM oven/bun:1.4.2-slim@sha256:cb3bbbb08e13a4a2ff400f24c7a2a1d5efa83f6ef8544d52d95a519631e2fc61
WORKDIR /app
ENV NODE_ENV=production NO_PROXY=127.0.0.1,localhost
COPY --from=dependencies /workerd /usr/local/bin/workerd
COPY --from=dependencies /app ./
COPY LICENSE NOTICE THIRD_PARTY_LICENSES ./
COPY client/src client/src
COPY server/src server/src
USER bun
EXPOSE 3991
HEALTHCHECK --interval=5s --timeout=3s --start-period=10s --retries=12 \
  CMD ["bun", "-e", "const {ok} = await fetch(`http://127.0.0.1:${process.env.FUNCTIONS_HTTP_PORT || 3991}/readyz`); process.exit(ok ? 0 : 1)"]
CMD ["bun", "server/src/main.ts"]
