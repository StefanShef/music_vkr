/**
 * Скачивание трека: поиск в YouTube Music + загрузка через yt-dlp в MP3.
 * Общая логика для CLI (download_mp3.mjs) и веб-сервера (server.mjs).
 */

import { mkdir, access } from "node:fs/promises";
import path from "node:path";

import YTMusic from "ytmusic-api";
import { create as createYoutubeDl } from "youtube-dl-exec";

export const MEDIA_DIR = "media";
// Бинарник yt-dlp берём из Python-окружения проекта (postinstall
// пакета youtube-dl-exec в этой системе заблокирован npm).
const youtubedl = createYoutubeDl(".venv/bin/yt-dlp");

let ytmusicClient = null;

async function getYTMusic() {
  if (!ytmusicClient) {
    ytmusicClient = new YTMusic();
    await ytmusicClient.initialize();
  }
  return ytmusicClient;
}

export async function searchSong(query) {
  // Ищет строго песни и возвращает самый релевантный результат.
  const ytmusic = await getYTMusic();
  const results = await ytmusic.searchSongs(query);
  return results.length > 0 ? results[0] : null;
}

export function sanitizeFilename(name) {
  // Убирает символы, недопустимые в именах файлов.
  const clean = name.replace(/[/\\:*?"<>|]/g, "").trim();
  return clean || "track";
}

async function fileExists(filePath) {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

export async function downloadAsMp3(videoId, title) {
  // Скачивает лучшую аудиодорожку и конвертирует в MP3 192 kbps.
  // Если файл уже существует — повторно не скачивает.
  const url = `https://www.youtube.com/watch?v=${videoId}`;
  await mkdir(MEDIA_DIR, { recursive: true });
  const filename = sanitizeFilename(title);
  const mp3Path = path.join(MEDIA_DIR, `${filename}.mp3`);

  if (await fileExists(mp3Path)) {
    return mp3Path;
  }

  await youtubedl(url, {
    extractAudio: true,
    audioFormat: "mp3",
    audioQuality: "192",
    format: "bestaudio/best",
    output: path.join(MEDIA_DIR, `${filename}.%(ext)s`),
  });

  return mp3Path;
}

export async function downloadByQuery(query) {
  // Полный конвейер: запрос -> поиск -> скачивание. Возвращает путь к mp3 и данные трека.
  const track = await searchSong(query);
  if (!track) {
    return null;
  }
  const mp3Path = await downloadAsMp3(track.videoId, track.name);
  return { track, mp3Path };
}
