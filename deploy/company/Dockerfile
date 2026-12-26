# One OneCrew OS for a whole company, on the company's own server.
#   docker compose -f deploy/company/compose.yml up -d --build
#
# It starts as root on purpose: each employee allowed to run jobs here gets a system account of their own, and only root
# can start a program as another account. The web server's own programs run without tools, and people's agents never
# run as root. Everything that changes lives in the /data volume.
FROM node:24-bookworm-slim AS web
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY src ./src
COPY apps/onecrew-website/assets ./apps/onecrew-website/assets
RUN npm run web:build

FROM node:24-bookworm AS terminal
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund

FROM node:24-bookworm-slim
ARG CLAUDE_CODE_VERSION=latest
ARG CODEX_VERSION=latest
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl git openssl openssh-client passwd poppler-utils procps ripgrep tini util-linux \
 && curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg -o /usr/share/keyrings/githubcli.gpg \
 && echo "deb [arch=$(dpkg --print-architecture) signed-by=/usr/share/keyrings/githubcli.gpg] https://cli.github.com/packages stable main" > /etc/apt/sources.list.d/github-cli.list \
 && apt-get update && apt-get install -y --no-install-recommends gh \
 && rm -rf /var/lib/apt/lists/*
# Each agent is a large download of its own, so one that is cut off does not repeat the other.
RUN npm install -g --no-audit --no-fund "@anthropic-ai/claude-code@${CLAUDE_CODE_VERSION}" && rm -rf /root/.npm
RUN npm install -g --no-audit --no-fund "@openai/codex@${CODEX_VERSION}" && rm -rf /root/.npm
WORKDIR /app
COPY package.json brand.json brand-icon.png brand-icon-192.png brand-icon-512.png LICENSE ./
COPY bin ./bin
COPY src ./src
COPY deploy/company/start.mjs ./start.mjs
COPY --from=terminal /app/node_modules ./node_modules
COPY --from=web /app/build/web-app ./build/web-app
# The command and the server both go through start.mjs, which runs the version an owner chose on the page.
RUN ln -s /app/start.mjs /usr/local/bin/onecrew && chmod +x /app/start.mjs /app/bin/onecrew.js \
 && mkdir -p /data/server /data/people /data/app && chmod 700 /data/server && chmod 711 /data /data/people && chmod 755 /data/app
ENV NODE_ENV=production \
    LANG=C.UTF-8 \
    HOME=/data/server/home \
    ONECREW_HOME=/data/server/onecrew \
    ONECREW_HOST_ROOT=/data/server/company \
    ONECREW_HOST_PEOPLE=/data/people \
    ONECREW_APP_DIR=/data/app \
    ONECREW_IMAGE_LEVEL=1 \
    ONECREW_HOST_LISTEN=0.0.0.0 \
    ONECREW_HOST_PORT=8443 \
    DISABLE_AUTOUPDATER=1
VOLUME /data
EXPOSE 8443
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 CMD ["curl", "-fsSk", "-o", "/dev/null", "https://127.0.0.1:8443/healthz"]
ENTRYPOINT ["tini", "--"]
CMD ["sh", "-c", "umask 077; mkdir -p \"$HOME\" \"$ONECREW_HOME\" \"$ONECREW_HOST_ROOT\" && chmod 700 /data/server && mkdir -p \"$ONECREW_APP_DIR\" && chmod 755 \"$ONECREW_APP_DIR\" && cd \"$ONECREW_HOST_ROOT\" && exec onecrew host serve"]
