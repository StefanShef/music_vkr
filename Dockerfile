FROM node:24-alpine

# ffmpeg — конвертация в MP3; yt-dlp — скачивание аудио.
# Артефакт "yt-dlp" из релизов — это Python-zipapp, поэтому нужен python3.
RUN apk add --no-cache ffmpeg curl python3 \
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

ENV NODE_ENV=production \
    YT_DLP_PATH=/usr/local/bin/yt-dlp

EXPOSE 3000
CMD ["node", "server.mjs"]
