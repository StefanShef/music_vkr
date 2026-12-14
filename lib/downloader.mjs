/**
 * Скачивание трека: поиск в YouTube Music + загрузка через yt-dlp в MP3.
 * Общая логика для CLI (download_mp3.mjs) и веб-сервера (server.mjs).
 */

import { mkdir, access } from "node:fs/promises";
import path from "node:path";
import { spawn } from "node:child_process";
import { PassThrough, Readable } from "node:stream";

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

/** Имя исполнителя из результата ytmusic-api (объект, массив или строка). */
function artistNameOf(r) {
  const a = r?.artist;
  if (!a) return "";
  if (typeof a === "string") return a;
  if (Array.isArray(a)) return a.map((x) => x?.name ?? "").join(" ");
  return a.name ?? "";
}

/**
 * Стабильная сортировка: кандидаты с совпадающим исполнителем — первыми.
 * YouTube Music выдаёт каверы и караоке-версии наравне с оригиналом,
 * поэтому среди совпавших по названию предпочитаем «своего» исполнителя.
 */
function artistFirst(list, expectedArtist) {
  const e = normTitle(expectedArtist);
  if (!e) return list;
  const match = (r) => {
    const a = normTitle(artistNameOf(r));
    return a === e || (a !== "" && a.includes(e));
  };
  return [...list.filter(match), ...list.filter((r) => !match(r))];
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
 * Список видеокандидатов под запрос в порядке приоритета:
 * 1) точные совпадения названия среди песен YouTube Music;
 * 2) точное совпадение среди видео YouTube Music;
 * 3) точное совпадение в обычном поиске YouTube (нетегированные видео);
 * 4) иначе — самый релевантный результат YouTube Music, как раньше.
 * Возвращается список, а не один трек: YouTube Music иногда отдаёт
 * первым результатом «заглушку» без аудио, и стриминг перебирает
 * кандидатов, пока не найдёт рабочего.
 */
/** Вызов ytmusic-api с повтором: TLS до YouTube иногда рвётся,
 *  и проглоченная ошибка не должна превращаться в «трек не найден». */
async function ytmSearch(fn, query, attempts = 3) {
  let result = [];
  for (let i = 0; i < attempts; i += 1) {
    const r = await fn(query).catch(() => null);
    if (Array.isArray(r)) return r; // даже пустой массив — честный ответ
    await new Promise((resolve) => setTimeout(resolve, 700 * (i + 1)));
  }
  return result;
}

export async function pickTrackCandidates(query, expectedTitle, expectedArtist) {
  const ytmusic = await getYTMusic();
  const songs = await ytmSearch(ytmusic.searchSongs.bind(ytmusic), query);
  const expected = expectedTitle ? normTitle(expectedTitle) : null;
  let list;
  if (expected) {
    const exactSongs = songs.filter((r) => normTitle(r.name) === expected);
    if (exactSongs.length > 0) {
      list = artistFirst(exactSongs, expectedArtist);
    } else {
      const videos = await ytmSearch(ytmusic.searchVideos.bind(ytmusic), query);
      const exactVideo = videos.filter((r) => normTitle(r.name) === expected);
      if (exactVideo.length > 0) {
        list = artistFirst(exactVideo, expectedArtist);
      } else {
        const yt = await searchYoutube(query).catch(() => []);
        const exactYt = yt.filter((r) => normTitle(r.name) === expected);
        list = exactYt.length > 0 ? artistFirst(exactYt, expectedArtist) : [];
      }
    }
    if (list.length === 0) list = artistFirst(songs, expectedArtist).slice(0, 1);
  } else {
    list = songs.slice(0, 1);
  }
  // Дедупликация по videoId с сохранением порядка.
  const seen = new Set();
  return list.filter((t) => t && !seen.has(t.videoId) && seen.add(t.videoId));
}

export async function pickTrack(query, expectedTitle, expectedArtist) {
  const list = await pickTrackCandidates(query, expectedTitle, expectedArtist);
  return list[0] ?? null;
}

export async function downloadByQuery(query, expectedTitle, expectedArtist) {
  // Кандидаты перебираем, как в стриминге: первый результат YouTube Music
  // может оказаться «заглушкой» без аудио или недоступным роликом —
  // пробуем следующего, а не падаем с 502 на первом же.
  const cached = trackCacheGet(query);
  if (cached) {
    try {
      const mp3Path = await downloadAsMp3(cached.videoId, cached.name);
      return { track: cached, mp3Path };
    } catch {
      trackCacheDrop(query);
    }
  }
  const candidates = (await pickTrackCandidates(query, expectedTitle, expectedArtist)).slice(0, 4);
  if (candidates.length === 0) return null;
  let lastErr = null;
  for (const track of candidates) {
    try {
      const mp3Path = await downloadAsMp3(track.videoId, track.name);
      trackCacheSet(query, track); // запоминаем рабочего кандидата, как стриминг
      return { track, mp3Path };
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr ?? new Error("не удалось скачать трек");
}

// --- Потоковое воспроизведение без сохранения файла ---

// Кэши: запрос -> РАБОЧИЙ трек (videoId стабилен, TTL сутки) и videoId ->
// прямой URL (googlevideo-ссылка протухает ~за 6 часов, TTL 5 часов).
// В кэш попадают только кандидаты, прошедшие пробу ссылки, — «заглушки»
// YouTube Music без аудио отсеиваются и не запоминаются.
const TRACK_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const STREAM_URL_TTL_MS = 5 * 60 * 60 * 1000;
const trackCache = new Map(); // normQuery -> { track, at }
const streamUrlCache = new Map(); // videoId -> { url, at }

function trackCacheGet(query) {
  const hit = trackCache.get(normTitle(query));
  return hit && Date.now() - hit.at < TRACK_CACHE_TTL_MS ? hit.track : null;
}

function trackCacheSet(query, track) {
  trackCache.set(normTitle(query), { track, at: Date.now() });
}

function trackCacheDrop(query) {
  trackCache.delete(normTitle(query));
}

function firstLine(s) {
  const line = String(s).split("\n").map((l) => l.trim()).find(Boolean);
  if (!line) throw new Error("yt-dlp не вернул URL");
  return line;
}

/**
 * Проба googlevideo-ссылки: статус < 400 и разумный объём. Отсекает
 * «заглушки» — ролики-заместители на ~90 КБ без аудио, которые YouTube
 * Music иногда выдаёт за песню. Если размер неизвестен (частичный ответ
 * без content-range), ссылка считается рабочей.
 */
async function probeStreamUrl(url) {
  try {
    const resp = await fetch(url, {
      headers: { Range: "bytes=0-0" },
      redirect: "follow",
      signal: AbortSignal.timeout(8000),
    });
    await resp.body?.cancel().catch(() => {});
    if (resp.status >= 400) return false;
    const range = resp.headers.get("content-range");
    const total = range
      ? Number(range.split("/")[1])
      : Number(resp.headers.get("content-length"));
    return !Number.isFinite(total) || total > 500_000;
  } catch {
    return false;
  }
}

/**
 * Прямая ссылка на аудио (googlevideo). visionos-клиент резолвится примерно
 * в 2 раза быстрее дефолтного (~2.5 с против ~5 с) и отдаёт ссылки без
 * nsig-дешифровки; при сбое или деградированной ссылке — фолбэк на
 * дефолтный клиент. Ссылка без реального аудио («заглушка») считается
 * ошибкой.
 */
async function resolveStreamUrl(videoId) {
  const url = `https://www.youtube.com/watch?v=${videoId}`;
  try {
    const out = await youtubedl(url, {
      getUrl: true,
      format: "bestaudio/best",
      noPlaylist: true,
      jsRuntimes: "node",
      extractorArgs: "youtube:player_client=visionos",
    });
    const candidate = firstLine(out);
    if (await probeStreamUrl(candidate)) return candidate;
  } catch {
    // visionos-клиент не справился — пробуем дефолтный набор клиентов
  }
  const out = await youtubedl(url, {
    getUrl: true,
    format: "bestaudio/best",
    noPlaylist: true,
    jsRuntimes: "node",
  });
  const candidate = firstLine(out);
  if (!(await probeStreamUrl(candidate))) {
    throw new Error("ролик без аудиопотока (заглушка)");
  }
  return candidate;
}

async function getStreamUrl(videoId, { refresh = false } = {}) {
  const hit = streamUrlCache.get(videoId);
  if (!refresh && hit && Date.now() - hit.at < STREAM_URL_TTL_MS) return hit.url;
  const url = await resolveStreamUrl(videoId);
  streamUrlCache.set(videoId, { url, at: Date.now() });
  return url;
}

/** Тело googlevideo подаём в ffmpeg через fetch + stdin. Заголовок Range
 *  обязателен: plain GET без Range YouTube троттлит (~300 КБ/с) или режет
 *  с 403, а range-запрос идёт на полной скорости (~2.7 МБ/с).
 *  seekSec > 0 — перемотка: на pipe-входе HTTP-Range недоступен, поэтому
 *  ffmpeg пропускает начало декодированием (входной -ss до -i). */
async function openMp3Stream(videoUrl, seekSec = 0) {
  // Таймаут только на получение заголовков (TTFB): если применить
  // AbortSignal.timeout ко всему fetch, он оборвёт и скачивание тела —
  // длинный трек на просадке скорости падал посередине и ронял процесс.
  const ctrl = new AbortController();
  const ttfbTimer = setTimeout(() => ctrl.abort(), 15000);
  let resp;
  try {
    resp = await fetch(videoUrl, {
      headers: { Range: "bytes=0-" },
      signal: ctrl.signal,
    });
  } finally {
    clearTimeout(ttfbTimer);
  }
  if (!resp.ok || !resp.body) {
    throw new Error(`googlevideo: HTTP ${resp.status}`);
  }
  const seekArgs = seekSec > 0 ? ["-ss", String(seekSec)] : [];
  const ffmpeg = spawn("ffmpeg", [
    "-hide_banner", "-loglevel", "error",
    ...seekArgs,
    "-i", "pipe:0",
    "-f", "mp3", "-b:a", "192k",
    "pipe:1",
  ], { stdio: ["pipe", "pipe", "pipe"] });

  let errBuf = "";
  ffmpeg.stderr.on("data", (d) => (errBuf += d));
  let killed = false;
  const kill = () => {
    if (killed) return;
    killed = true;
    body.destroy();
    ffmpeg.kill("SIGKILL");
  };

  const body = Readable.fromWeb(resp.body);
  ffmpeg.stdin.on("error", () => {}); // EPIPE, если ffmpeg упал раньше входа
  // Ошибку тела (обрыв соединения) гасим сами, иначе необработанный
  // 'error' на Readable роняет весь процесс.
  body.on("error", (err) => {
    errBuf += ` googlevideo: ${err.message};`;
    kill();
  });
  body.pipe(ffmpeg.stdin);
  ffmpeg.once("exit", () => body.destroy());

  return { ffmpeg, stream: ffmpeg.stdout, kill, errorText: () => errBuf.slice(-400) };
}

/**
 * Ждём первые аудиоданные. Порог в 16 КБ обязателен: ffmpeg мгновенно пишет
 * ID3-заголовок (~140 байт) даже если входная ссылка протухла, поэтому
 * «первый чанк» сам по себе успеха не гарантирует. Если ссылка мертва,
 * ffmpeg падает до порога — и мы уходим на повтор со свежим резолвом.
 */
function waitFirstBytes(handle, minBytes = 16384, timeoutMs = 30000) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let settled = false;

    const done = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      handle.stream.off("data", onData);
      handle.stream.off("end", onEnd);
      handle.ffmpeg.off("exit", onExit);
      fn(value);
    };
    const fail = (err) => done(reject, err);
    const timer = setTimeout(
      () => fail(new Error("таймаут ожидания потока")),
      timeoutMs,
    );

    const onData = (chunk) => {
      chunks.push(chunk);
      size += chunk.length;
      if (size >= minBytes) {
        handle.stream.pause(); // дальше отдадим через pipe — без потери данных
        done(resolve, Buffer.concat(chunks));
      }
    };
    const onEnd = () => fail(new Error(handle.errorText() || "пустой поток"));
    const onExit = (code) => {
      if (code !== 0) {
        fail(new Error(handle.errorText() || `ffmpeg завершился с кодом ${code}`));
      }
    };
    handle.stream.on("data", onData);
    handle.stream.once("end", onEnd);
    handle.ffmpeg.once("exit", onExit);
  });
}

/**
 * Открывает MP3-поток по уже выбранному треку. Возвращает «заряженный»
 * стрим (первые аудиоданные получены). При протухшей ссылке — один повтор
 * со свежим резолвом.
 */
async function streamTrack(track, seekSec = 0) {
  let lastErr = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const url = await getStreamUrl(track.videoId, { refresh: attempt > 0 });
      const handle = await openMp3Stream(url, seekSec);
      try {
        const head = await waitFirstBytes(handle);
        const out = new PassThrough();
        out.write(head);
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

export async function streamByQuery(query, expectedTitle, expectedArtist, seekSec = 0) {
  // Сначала кэшированный рабочий трек; если он перестал играть — ищем заново.
  const cached = trackCacheGet(query);
  if (cached) {
    try {
      return await streamTrack(cached, seekSec);
    } catch {
      trackCacheDrop(query);
    }
  }
  // Перебираем кандидатов: первый результат YouTube Music может оказаться
  // «заглушкой» без аудио — пропускаем его и берём следующий.
  const candidates = (await pickTrackCandidates(query, expectedTitle, expectedArtist)).slice(0, 4);
  if (candidates.length === 0) return null;
  let lastErr = null;
  for (const track of candidates) {
    try {
      const result = await streamTrack(track, seekSec);
      trackCacheSet(query, track); // запоминаем рабочего кандидата
      return result;
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr ?? new Error("не удалось открыть аудиопоток");
}

/** Лёгкий прогрев кэша (префетч при наведении на карточку): поиск рабочего
 *  трека + прямой URL. Перебор кандидатов как в streamByQuery. */
export async function resolveByQuery(query, expectedTitle, expectedArtist) {
  const cached = trackCacheGet(query);
  if (cached) {
    try {
      await getStreamUrl(cached.videoId);
      return { track: cached };
    } catch {
      trackCacheDrop(query);
    }
  }
  const candidates = (await pickTrackCandidates(query, expectedTitle, expectedArtist)).slice(0, 4);
  for (const track of candidates) {
    try {
      await getStreamUrl(track.videoId);
      trackCacheSet(query, track);
      return { track };
    } catch {
      // кандидат не отдал рабочую ссылку — пробуем следующего
    }
  }
  return null;
}

// --- Отрывки для «Угадай мелодию»: только первые 20 секунд ---

export const CLIPS_DIR = path.join(MEDIA_DIR, "clips");

/**
 * Скачивает начальные 20 секунд трека (--download-sections режет
 * поток на лету, целиком песня не скачивается). Кэшируется по имени.
 */
export async function downloadClipByQuery(query, expectedTitle, expectedArtist) {
  const track = await pickTrack(query, expectedTitle, expectedArtist);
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
