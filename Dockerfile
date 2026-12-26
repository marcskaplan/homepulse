FROM node:22-slim

RUN apt-get update \
  && apt-get install -y --no-install-recommends chromium ffmpeg ca-certificates \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

ENV NODE_ENV=production \
    PUPPETEER_EXECUTABLE_PATH=/usr/bin/chromium

COPY package.json ./
RUN npm install --omit=dev

COPY server.js firebase-applet-config.json ./
COPY lib ./lib
COPY dist ./dist

EXPOSE 8080
CMD ["node", "server.js"]
