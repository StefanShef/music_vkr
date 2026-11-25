# --- Стадия 1: сборка фронтенда (TypeScript + Vite → public/dist) ---
FROM node:24-alpine AS frontend-build
WORKDIR /app
COPY package.json package-lock.json ./
# dev-зависимости (vite, typescript) нужны для сборки — ставим всё.
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY vite.config.ts ./
COPY frontend ./frontend
RUN npm run build:front

# --- Стадия 2: рантайм приложения ---
FROM node:24-alpine

# ffmpeg — конвертация в MP3; yt-dlp — скачивание аудио.
# Артефакт "yt-dlp" из релизов — это Python-zipapp, поэтому нужен python3.
# YT_DLP_REFETCH — cache-bust: меняйте значение build-arg, чтобы скачать
# свежий yt-dlp (релизы выходят часто, старые версии ломаются на YouTube).
ARG YT_DLP_REFETCH=1
RUN apk add --no-cache ffmpeg curl python3 \
 && echo "yt-dlp refetch: $YT_DLP_REFETCH" \
 && curl -fsSL https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp \
      -o /usr/local/bin/yt-dlp \
 && chmod +x /usr/local/bin/yt-dlp

WORKDIR /app

COPY package.json package-lock.json ./
# --ignore-scripts: пропускаем postinstall (youtube-dl-exec качает свой
# бинарник — он нам не нужен, yt-dlp ставится слоем выше и без этого шага
# сборка может подвисать на скачивании из GitHub)
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund

COPY . .
# Собранный фронтенд из первой стадии.
COPY --from=frontend-build /app/public/dist ./public/dist

ENV NODE_ENV=production \
    YT_DLP_PATH=/usr/local/bin/yt-dlp

EXPOSE 3000
CMD ["node", "server.mjs"]
