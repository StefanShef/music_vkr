FROM python:3.12-slim

# ffmpeg — конвертация в wav; yt-dlp — скачивание аудио;
# nodejs — JS-рантайм для yt-dlp (YouTube без него отдаёт не все форматы).
# YT_DLP_REFETCH — cache-bust, как в корневом Dockerfile.
ARG YT_DLP_REFETCH=1
RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg curl nodejs \
 && rm -rf /var/lib/apt/lists/* \
 && echo "yt-dlp refetch: $YT_DLP_REFETCH" \
 && curl -fsSL https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp \
      -o /usr/local/bin/yt-dlp \
 && chmod +x /usr/local/bin/yt-dlp

WORKDIR /worker

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY . .

CMD ["python", "worker.py", "enrich-loop"]
