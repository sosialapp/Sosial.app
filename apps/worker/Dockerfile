# Sosial publish worker: builds TypeScript, runs the claim, dispatch,
# complete loop. selfhost/docker-compose.yml builds it from apps/worker.
# Required env: WORKER_SUPABASE_URL, WORKER_SERVICE_ROLE_KEY (service_role!).
#
# node:20-slim (Debian), NOT alpine: sharp ships glibc prebuilds and fails
# on musl. package-lock.json is committed, so `npm ci` is reproducible.
FROM node:20-slim
WORKDIR /app
# ffmpeg fits videos into TikTok's 360..4096 px box when needed.
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json tsconfig.json ./
RUN npm ci --no-audit --no-fund && npm install -g typescript
COPY src ./src
RUN tsc -p tsconfig.json
CMD ["node", "dist/index.js"]
