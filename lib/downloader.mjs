/**
 * Скачивание трека: поиск в YouTube Music + загрузка через yt-dlp в MP3.
 * Общая логика для CLI (download_mp3.mjs) и веб-сервера (server.mjs).
 */

import { mkdir, access } from "node:fs/promises";
import path from "node:path";

import YTMusic from "ytmusic-api";
import { create as createYoutubeDl } from "youtube-dl-exec";

export const MEDIA_DIR = "media";
// Путь к бинарнику yt-dlp: в Docker — /usr/local/bin/yt-dlp (env YT_DLP_PATH),
// локально — из Python-окружения проекта (postinstall youtube-dl-exec
// в этой системе заблокирован npm).
const youtubedl = createYoutubeDl(process.env.YT_DLP_PATH || ".venv/bin/yt-dlp");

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

/** Нормализация названия для сравнения: регистр, знаки, пробелы. */
function normTitle(s) {
  return (s || "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Поиск по обычному YouTube через yt-dlp (ytsearch). Находит и видео
 * без категории «Музыка», которых нет в выдаче YouTube Music.
 */
async function searchYoutube(query, limit = 5) {
  const data = await youtubedl(`ytsearch${limit}:${query}`, {
    dumpSingleJson: true,
    flatPlaylist: true,
  });
  return (data.entries || []).map((e) => ({
    videoId: e.id,
    name: e.title,
    artist: { name: e.channel ?? "YouTube" },
  }));
}

/**
 * Выбирает лучший видеокандидат под запрос:
 * 1) точное совпадение названия среди песен YouTube Music;
 * 2) точное совпадение среди видео YouTube Music;
 * 3) точное совпадение в обычном поиске YouTube (нетегированные видео);
 * 4) иначе — самый релевантный результат YouTube Music, как раньше.
 */
export async function pickTrack(query, expectedTitle) {
  const ytmusic = await getYTMusic();
  const songs = await ytmusic.searchSongs(query).catch(() => []);
  const expected = expectedTitle ? normTitle(expectedTitle) : null;

  if (expected) {
    const exactSong = songs.find((r) => normTitle(r.name) === expected);
    if (exactSong) return exactSong;

    const videos = await ytmusic.searchVideos(query).catch(() => []);
    const exactVideo = videos.find((r) => normTitle(r.name) === expected);
    if (exactVideo) return exactVideo;

    const yt = await searchYoutube(query).catch(() => []);
    const exactYt = yt.find((r) => normTitle(r.name) === expected);
    if (exactYt) return exactYt;
  }

  return songs[0] ?? null;
}

export async function downloadByQuery(query, expectedTitle) {
  // Полный конвейер: запрос -> выбор лучшего кандидата -> скачивание.
  const track = await pickTrack(query, expectedTitle);
  if (!track) {
    return null;
  }
  const mp3Path = await downloadAsMp3(track.videoId, track.name);
  return { track, mp3Path };
}
