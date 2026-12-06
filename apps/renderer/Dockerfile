# Sosial renderer: headless Chromium that screenshots Studio cards.
# The Playwright image already carries Chromium and its system libraries;
# Noto covers CJK text and emoji on cards.
FROM mcr.microsoft.com/playwright:v1.64.1-noble

RUN apt-get update \
 && apt-get install -y --no-install-recommends fonts-noto-cjk fonts-noto-core fonts-noto-color-emoji \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund --omit=dev
COPY src ./src

ENV NODE_ENV=production
USER pwuser
CMD ["node", "src/index.mjs"]
