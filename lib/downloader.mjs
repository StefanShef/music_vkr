/**
 * Скачивание трека: поиск в YouTube Music + загрузка через yt-dlp в MP3.
 * Общая логика для CLI (download_mp3.mjs) и веб-сервера (server.mjs).
 */

import { mkdir, access } from "node:fs/promises";
import path from "node:path";
import { spawn } from "node:child_process";
import { PassThrough } from "node:stream";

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
    jsRuntimes: "node",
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

// --- Потоковое воспроизведение без сохранения файла ---

// Кэши: запрос -> трек (videoId стабилен, TTL сутки) и videoId -> прямой URL
// (googlevideo-ссылка протухает ~за 6 часов, TTL 5 часов). Механика поиска
// не меняется: на промахе кэша вызывается тот же pickTrack.
const TRACK_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const STREAM_URL_TTL_MS = 5 * 60 * 60 * 1000;
const trackCache = new Map(); // normQuery -> { track, at }
const streamUrlCache = new Map(); // videoId -> { url, at }

async function pickTrackCached(query, expectedTitle) {
  const key = normTitle(query);
  const hit = trackCache.get(key);
  if (hit && Date.now() - hit.at < TRACK_CACHE_TTL_MS) return hit.track;
  const track = await pickTrack(query, expectedTitle);
  if (track) trackCache.set(key, { track, at: Date.now() });
  return track;
}

function firstLine(s) {
  const line = String(s).split("\n").map((l) => l.trim()).find(Boolean);
  if (!line) throw new Error("yt-dlp не вернул URL");
  return line;
}

/**
 * Прямая ссылка на аудио (googlevideo). android-клиент отдаёт форматы
 * без nsig-дешифровки, поэтому резолв в 2–3 раза быстрее стандартного
 * web-клиента с --js-runtimes; при сбое — фолбэк на него.
 */
async function resolveStreamUrl(videoId) {
  const url = `https://www.youtube.com/watch?v=${videoId}`;
  try {
    const out = await youtubedl(url, {
      getUrl: true,
      format: "bestaudio/best",
      noPlaylist: true,
      extractorArgs: "youtube:player_client=android",
    });
    return firstLine(out);
  } catch {
    const out = await youtubedl(url, {
      getUrl: true,
      format: "bestaudio/best",
      noPlaylist: true,
      jsRuntimes: "node",
    });
    return firstLine(out);
  }
}

async function getStreamUrl(videoId, { refresh = false } = {}) {
  const hit = streamUrlCache.get(videoId);
  if (!refresh && hit && Date.now() - hit.at < STREAM_URL_TTL_MS) return hit.url;
  const url = await resolveStreamUrl(videoId);
  streamUrlCache.set(videoId, { url, at: Date.now() });
  return url;
}

/** ffmpeg читает googlevideo напрямую и транскодирует в MP3-поток. */
function openMp3Stream(videoUrl) {
  const ffmpeg = spawn("ffmpeg", [
    "-hide_banner", "-loglevel", "error",
    "-reconnect", "1", "-reconnect_streamed", "1", "-reconnect_delay_max", "5",
    "-i", videoUrl,
    "-f", "mp3", "-b:a", "192k",
    "pipe:1",
  ], { stdio: ["ignore", "pipe", "pipe"] });

  let errBuf = "";
  ffmpeg.stderr.on("data", (d) => (errBuf += d));
  let killed = false;
  const kill = () => {
    if (killed) return;
    killed = true;
    ffmpeg.kill("SIGKILL");
  };
  return { ffmpeg, stream: ffmpeg.stdout, kill, errorText: () => errBuf.slice(-400) };
}

/** Ждём первый байт: если ссылка протухла, ffmpeg упадёт сразу и быстро. */
function waitFirstChunk(handle, timeoutMs = 30000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error("таймаут ожидания потока")),
      timeoutMs,
    );
    handle.stream.once("data", (chunk) => {
      clearTimeout(timer);
      handle.stream.pause(); // отдадим через pipe — без потери данных
      resolve(chunk);
    });
    handle.stream.once("end", () => {
      clearTimeout(timer);
      reject(new Error(handle.errorText() || "пустой поток"));
    });
    handle.ffmpeg.once("exit", (code) => {
      if (code !== 0) {
        clearTimeout(timer);
        reject(new Error(handle.errorText() || `ffmpeg завершился с кодом ${code}`));
      }
    });
  });
}

/**
 * Открывает MP3-поток по уже выбранному треку. Возвращает «заряженный»
 * стрим (первый чанк получен). При протухшей ссылке — один повтор
 * со свежим резолвом.
 */
async function streamTrack(track) {
  let lastErr = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const url = await getStreamUrl(track.videoId, { refresh: attempt > 0 });
      const handle = openMp3Stream(url);
      try {
        const firstChunk = await waitFirstChunk(handle);
        const out = new PassThrough();
        out.write(firstChunk);
        handle.stream.pipe(out);
        return { track, stream: out, kill: handle.kill, errorText: handle.errorText };
      } catch (err) {
        handle.kill();
        lastErr = err;
        streamUrlCache.delete(track.videoId);
      }
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr ?? new Error("не удалось открыть аудиопоток");
}

export async function streamByQuery(query, expectedTitle) {
  const track = await pickTrackCached(query, expectedTitle);
  if (!track) return null;
  return streamTrack(track);
}

/** Лёгкий прогрев кэша (префетч при наведении на карточку): поиск + прямой URL. */
export async function resolveByQuery(query, expectedTitle) {
  const track = await pickTrackCached(query, expectedTitle);
  if (!track) return null;
  await getStreamUrl(track.videoId);
  return { track };
}

// --- Отрывки для «Угадай мелодию»: только первые 20 секунд ---

export const CLIPS_DIR = path.join(MEDIA_DIR, "clips");

/**
 * Скачивает начальные 20 секунд трека (--download-sections режет
 * поток на лету, целиком песня не скачивается). Кэшируется по имени.
 */
export async function downloadClipByQuery(query, expectedTitle) {
  const track = await pickTrack(query, expectedTitle);
  if (!track) return null;
  const url = `https://www.youtube.com/watch?v=${track.videoId}`;
  await mkdir(CLIPS_DIR, { recursive: true });
  const filename = sanitizeFilename(`${track.name}-${track.videoId}.clip`);
  const mp3Path = path.join(CLIPS_DIR, `${filename}.mp3`);

  if (await fileExists(mp3Path)) {
    return { track, mp3Path };
  }

  await youtubedl(url, {
    extractAudio: true,
    audioFormat: "mp3",
    audioQuality: "192",
    format: "bestaudio/best",
    jsRuntimes: "node",
    downloadSections: "*00:00-00:20",
    output: path.join(CLIPS_DIR, `${filename}.%(ext)s`),
  });

  return { track, mp3Path };
}
