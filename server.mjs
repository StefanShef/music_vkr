/**
 * server.mjs
 * Веб-сервер агрегатора музыкальных API.
 *
 *   GET  /api/chart    — топ-20 Deezer Chart
 *   GET  /api/tracks   — продолжение чарта Deezer (позиции 21-100)
 *   GET  /api/search   — поиск треков по названию (Deezer)
 *   GET  /api/artist   — страница исполнителя (Deezer)
 *   GET  /api/album    — треклист альбома (Deezer / MusicBrainz)
 *   GET  /api/lyrics   — текст из LRCLIB (?artist=&track=&duration=)
 *   POST /api/download — скачивание через YouTube + yt-dlp -> { audioUrl }
 *
 * Треки и исполнители — только из Deezer, чтобы не было дублей
 * написаний имён между источниками. MusicBrainz остаётся как
 * запасной источник для треклистов альбомов и редких исполнителей.
 *
 * Списки треков сохраняются в PostgreSQL (если задан DATABASE_URL);
 * при недоступности внешних API эндпоинты отдают данные из БД.
 *
 * Запуск: .tools/node/bin/node server.mjs  (порт 3000)
 */

import express from "express";
import cookieParser from "cookie-parser";
import http from "node:http";
import path from "node:path";
import { access, unlink } from "node:fs/promises";

import { searchRecordings, releaseGroupTracklist } from "./lib/musicbrainz.mjs";
import { findArtistDeezer, artistAlbumsDeezer, artistTopTracksDeezer, albumTracklistDeezer, searchTracksDeezer } from "./lib/deezer.mjs";
import { resolveCover, resolveAlbumCover, fetchArtistPhoto } from "./lib/covers.mjs";
import { fetchTopTracks } from "./lib/chart.mjs";
import { getLyrics } from "./lib/lyrics.mjs";
import { downloadByQuery, downloadClipByQuery, streamByQuery, resolveByQuery, MEDIA_DIR, sanitizeFilename } from "./lib/downloader.mjs";
import { isDbEnabled, initSchema, saveTracks, getTracksBySource, setAudioPath } from "./lib/db.mjs";
import * as db from "./lib/db.mjs";
import * as auth from "./lib/auth.mjs";
import * as canon from "./lib/canon.mjs";
import { initChat, notifyRead } from "./lib/chat.mjs";

const PORT = Number(process.env.PORT) || 3000;
const CACHE_TTL_MS = 60 * 60 * 1000; // 1 час

const app = express();
app.use(express.json());
app.use(cookieParser());
// API не кэшируем в браузере: иначе после смены аккаунта
// (logout/login без перезагрузки SPA) GET-запросы отдаются из кэша
// прошлой сессии до первой перезагрузки страницы.
app.use("/api", (req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  next();
});
// Фронтенд собирается Vite из frontend/ в public/dist (см. Dockerfile).
app.use(express.static("public/dist"));
app.use("/media", express.static(MEDIA_DIR));

// --- Кэш чарта Deezer (100 позиций): /api/chart отдаёт топ-20,
// /api/tracks — продолжение чарта. Оба списка из ОДНОГО источника,
// чтобы не было дублей написаний исполнителей между секциями. ---
let chartCache = { at: 0, data: null };

async function getChart() {
  if (!chartCache.data || Date.now() - chartCache.at > CACHE_TTL_MS) {
    chartCache = { at: Date.now(), data: await fetchTopTracks(100) };
  }
  return chartCache.data;
}

// Сохранение в БД — best effort: ошибки записи не ломают ответ клиенту.
async function persist(tracks, source) {
  if (!isDbEnabled()) return;
  try {
    await saveTracks(tracks, source);
    // Каталог canonical растёт органически: чарт сидит в canonical_tracks
    // (без постановки в очередь обогащения — обогащаются только треки
    // с взаимодействиями).
    for (const t of tracks) {
      canon.canonizeTrack(t).catch((err) =>
        console.error("canonizeTrack(chart):", err.message),
      );
    }
  } catch (err) {
    console.error(`БД: не удалось сохранить ${source}:`, err.message);
  }
}

// Фолбэк на данные из БД, когда внешний API недоступен.
async function fromDb(source) {
  if (!isDbEnabled()) return null;
  const rows = await getTracksBySource(source);
  return rows.length > 0 ? rows : null;
}

app.get("/api/chart", async (_req, res) => {
  try {
    const data = (await getChart()).slice(0, 20);
    await persist(data, "deezer-chart");
    res.json(data);
  } catch (err) {
    console.error("/api/chart:", err.message);
    const fallback = await fromDb("deezer-chart").catch(() => null);
    if (fallback) return res.json(fallback);
    res.status(502).json({ error: "Не удалось получить чарт Deezer" });
  }
});

app.get("/api/tracks", async (_req, res) => {
  try {
    const data = (await getChart()).slice(20);
    await persist(data, "deezer-chart");
    res.json(data);
  } catch (err) {
    console.error("/api/tracks:", err.message);
    const fallback = await fromDb("deezer-chart").catch(() => null);
    if (fallback) return res.json(fallback);
    res.status(502).json({ error: "Не удалось получить треки из Deezer" });
  }
});

// Достраивает записи MusicBrainz обложками (CAA -> Deezer) и фото исполнителя.
// Используется только как последний фолбэк на странице исполнителя.
// Последовательно: вежливая нагрузка на Cover Art Archive и Deezer.
async function withCovers(recordings) {
  const tracks = [];
  for (const rec of recordings) {
    const cover = await resolveCover(rec);
    let artistPhoto = cover.artistPhoto;
    if (!artistPhoto) {
      artistPhoto = await fetchArtistPhoto(rec.artist);
    }
    tracks.push({ ...rec, coverUrl: cover.coverUrl, coverSource: cover.coverSource, artistPhoto });
  }
  return tracks;
}

// --- Поиск по названию (Deezer) ---

// Лёгкие подсказки для автодополнения: без обложек, только текст.
app.get("/api/search/suggest", async (req, res) => {
  const q = (req.query.q ?? "").trim();
  if (q.length < 2) return res.json([]);
  try {
    const results = await searchTracksDeezer(q, 8);
    res.json(results.map(({ title, artist, durationMs, coverUrl }) => ({ title, artist, durationMs, coverUrl })));
  } catch (err) {
    console.error("/api/search/suggest:", err.message);
    res.json([]); // подсказки опциональны — лучше пусто, чем ошибка
  }
});

// Полный поиск: карточки с обложками (у Deezer они включены в ответ).
app.get("/api/search", async (req, res) => {
  const q = (req.query.q ?? "").trim();
  if (!q) return res.status(400).json({ error: "Нужен параметр q" });
  try {
    res.json(await searchTracksDeezer(q, 12));
  } catch (err) {
    console.error("/api/search:", err.message);
    res.status(502).json({ error: "Поиск недоступен (Deezer не отвечает)" });
  }
});

// --- Страница исполнителя ---
// Источник данных — ТОЛЬКО Deezer (устойчивость: MusicBrainz часто
// недоступен; к тому же Deezer нормализует транслитерированные имена
// вроде "Valentin Struikalo" -> "Валентин Стрыкало").

app.get("/api/artist", async (req, res) => {
  const name = (req.query.name ?? "").trim();
  if (!name) {
    return res.status(400).json({ error: "Нужен параметр name" });
  }
  try {
    const artist = await findArtistDeezer(name);
    if (!artist) {
      // Deezer не знает исполнителя — последний шанс: текстовый
      // поиск треков в MusicBrainz.
      const tracks = await withCovers(await searchRecordings(`artist:"${name}"`, 10));
      return res.json({ name, photo: null, albums: [], tracks });
    }
    const [albums, tracks] = await Promise.all([
      artistAlbumsDeezer(artist.id, 100).catch(() => []),
      artistTopTracksDeezer(artist.id, 100).catch(() => []),
    ]);
    res.json({ name: artist.name, photo: artist.photo, albums, tracks });
  } catch (err) {
    console.error("/api/artist:", err.message);
    res.status(502).json({ error: "Не удалось загрузить исполнителя" });
  }
});

// --- Ленивая обложка альбома (для страницы исполнителя) ---

app.get("/api/cover", async (req, res) => {
  const rgid = (req.query.rgid ?? "").trim();
  const artistName = (req.query.artist ?? "").trim();
  const albumTitle = (req.query.album ?? "").trim();
  if (!rgid) {
    return res.status(400).json({ error: "Нужен параметр rgid" });
  }
  try {
    res.json(await resolveAlbumCover({ rgMbid: rgid, artist: artistName, album: albumTitle }));
  } catch (err) {
    console.error("/api/cover:", err.message);
    res.status(502).json({ error: "Не удалось загрузить обложку" });
  }
});

// --- Страница альбома: полный треклист (MusicBrainz rgid или Deezer id) ---

app.get("/api/album", async (req, res) => {
  const rgid = (req.query.rgid ?? "").trim();
  const deezerId = (req.query.deezer ?? "").trim();
  const artistName = (req.query.artist ?? "").trim();

  // Альбом из Deezer (страница исполнителя, собранная фолбэком).
  if (deezerId) {
    try {
      const data = await albumTracklistDeezer(deezerId);
      return res.json({ ...data, artist: artistName });
    } catch (err) {
      console.error("/api/album (deezer):", err.message);
      return res.status(502).json({ error: "Не удалось загрузить альбом из Deezer" });
    }
  }

  if (!rgid) {
    return res.status(400).json({ error: "Нужен параметр rgid или deezer" });
  }
  try {
    const tl = await releaseGroupTracklist(rgid);
    if (!tl) {
      return res.status(404).json({ error: "Релизы для альбома не найдены" });
    }
    // Обложка: CAA по релизу -> Deezer -> CAA по release-group.
    let cover = await resolveCover({ releaseMbid: tl.releaseMbid, artist: artistName, album: tl.title });
    if (!cover.coverUrl) {
      cover = await resolveAlbumCover({ rgMbid: rgid, artist: artistName, album: tl.title });
    }
    res.json({
      title: tl.title,
      artist: artistName,
      date: tl.date,
      coverUrl: cover.coverUrl,
      coverSource: cover.coverSource,
      tracks: tl.tracks,
    });
  } catch (err) {
    console.error("/api/album:", err.message);
    res.status(502).json({ error: "Не удалось загрузить альбом" });
  }
});

app.get("/api/lyrics", async (req, res) => {
  const { artist, track, duration } = req.query;
  if (!artist || !track) {
    return res.status(400).json({ error: "Нужны параметры artist и track" });
  }
  try {
    const durationSec = duration ? Math.round(Number(duration) / 1000) : null;
    res.json(await getLyrics({ artist, track, durationSec }));
  } catch (err) {
    console.error("/api/lyrics:", err.message);
    res.status(502).json({ error: "Не удалось получить текст из LRCLIB" });
  }
});

// Потоковое воспроизведение: Node скачивает googlevideo-ссылку (кэшируется)
// с Range-заголовком на полной скорости и подаёт в ffmpeg, который
// транскодирует в MP3 на лету; файл не сохраняется.
// streamByQuery возвращает «заряженный» поток (первый байт уже получен).
// Параметр seek (секунды) — серверная перемотка через ffmpeg -ss.
// Если трек уже скачан (плейлист «Скачанное») — отдаём локальный файл:
// мгновенный старт, Range-запросы и полная перемотка средствами браузера.
async function findLocalAudioFile(title, artist) {
  const candidates = [];
  if (isDbEnabled() && artist) {
    try {
      const p = await db.getAudioPath(title, artist);
      if (p) candidates.push(p);
    } catch {
      /* БД недоступна — пробуем по имени файла */
    }
  }
  candidates.push(path.join(MEDIA_DIR, `${sanitizeFilename(title)}.mp3`));
  for (const candidate of candidates) {
    try {
      await access(candidate);
      return candidate;
    } catch {
      /* нет такого файла — следующий кандидат */
    }
  }
  return null;
}

app.get("/api/stream", async (req, res) => {
  const { title, artist } = req.query;
  if (!title) {
    return res.status(400).json({ error: "Нужен параметр title" });
  }
  try {
    const local = await findLocalAudioFile(title, artist);
    if (local) {
      return res.sendFile(path.resolve(local));
    }
    const query = [title, artist].filter(Boolean).join(" - ");
    // seek — перемотка за пределы буфера: перезапускаем ffmpeg с -ss.
    const seek = Math.max(0, Number.parseFloat(req.query.seek) || 0);
    const result = await streamByQuery(query, title, artist, seek);
    if (!result) {
      return res.status(404).json({ error: "Трек не найден" });
    }
    res.setHeader("Content-Type", "audio/mpeg");
    res.setHeader("Cache-Control", "no-store");
    result.stream.pipe(res);
    res.on("close", () => result.kill());
  } catch (err) {
    console.error("/api/stream:", err.message);
    if (!res.headersSent) {
      res.status(502).json({ error: "Не удалось открыть аудиопоток" });
    }
  }
});

// Префетч: прогревает серверный кэш (поиск трека + прямой URL),
// чтобы к моменту клика по карточке стрим открывался мгновенно.
app.get("/api/stream/resolve", async (req, res) => {
  const { title, artist } = req.query;
  if (!title) {
    return res.status(400).json({ error: "Нужен параметр title" });
  }
  try {
    const query = [title, artist].filter(Boolean).join(" - ");
    const info = await resolveByQuery(query, title, artist);
    if (!info) {
      return res.status(404).json({ error: "Трек не найден" });
    }
    res.json({ ok: true, videoId: info.track.videoId });
  } catch (err) {
    console.error("/api/stream/resolve:", err.message);
    res.status(502).json({ error: "Не удалось открыть аудиопоток" });
  }
});

// Плейлист, куда попадают скачанные треки (создаётся при первом скачивании).
const DOWNLOADED_PLAYLIST = "Скачанное";

async function addToDownloadedPlaylist(userId, track) {
  const playlists = await db.getPlaylists(userId);
  let pl = playlists.find((p) => p.name === DOWNLOADED_PLAYLIST);
  if (!pl) {
    pl = await db.createPlaylist(userId, DOWNLOADED_PLAYLIST);
  }
  await db.addPlaylistTrack(userId, pl.id, trackId(track), track);
}

app.post("/api/download", auth.requireUser, async (req, res) => {
  const { title, artist, track } = req.body ?? {};
  if (!title) {
    return res.status(400).json({ error: "Нужен параметр title" });
  }
  try {
    // Формат запроса к YouTube Music: «Название - Исполнитель».
    const query = [title, artist].filter(Boolean).join(" - ");
    const result = await downloadByQuery(query, title, artist);
    if (!result) {
      return res.status(404).json({ error: "Трек не найден в YouTube Music" });
    }
    if (isDbEnabled()) {
      await setAudioPath(result.track.name, result.track.artist.name, result.mp3Path).catch((err) =>
        console.error("БД: не удалось записать audio_path:", err.message),
      );
      // Полные метаданные — из карточки на клиенте, иначе из ответа yt-dlp.
      const plTrack = track?.title
        ? track
        : { title: result.track.name, artist: result.track.artist.name };
      await addToDownloadedPlaylist(req.user.id, plTrack).catch((err) =>
        console.error("БД: не удалось добавить в «Скачанное»:", err.message),
      );
    }
    const filename = `${sanitizeFilename(result.track.name)}.mp3`;
    res.json({ audioUrl: `/media/${encodeURIComponent(filename)}` });
  } catch (err) {
    console.error("/api/download:", err.message);
    res.status(502).json({ error: "Не удалось скачать трек" });
  }
});

// TrackId'ы скачанных треков (плейлист «Скачанное») — для подсветки иконки.
app.get("/api/downloads", auth.requireUser, async (req, res) => {
  try {
    const playlists = await db.getPlaylists(req.user.id);
    const pl = playlists.find((p) => p.name === DOWNLOADED_PLAYLIST && p.isOwner);
    if (!pl) return res.json({ trackIds: [] });
    const detail = await db.getPlaylistTracks(req.user.id, pl.id);
    res.json({ trackIds: detail.tracks.map((t) => t.trackId) });
  } catch (err) {
    console.error("/api/downloads:", err.message);
    res.json({ trackIds: [] });
  }
});

// --- Аккаунты: регистрация, вход, сессия в httpOnly-куке ---

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function setSessionCookie(res, token, maxAgeMs) {
  res.cookie(auth.SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    maxAge: maxAgeMs,
  });
}

app.post("/api/auth/register", async (req, res) => {
  if (!auth.isAuthEnabled()) {
    return res.status(503).json({ error: "Аккаунты недоступны: не настроена база данных" });
  }
  const { email, password, name } = req.body ?? {};
  if (!email || !EMAIL_RE.test(email)) {
    return res.status(400).json({ error: "Укажите корректный email" });
  }
  if (!password || password.length < 6) {
    return res.status(400).json({ error: "Пароль должен быть не короче 6 символов" });
  }
  if (!name || !name.trim()) {
    return res.status(400).json({ error: "Укажите имя" });
  }
  try {
    const passwordHash = await auth.hashPassword(password);
    const user = await db.createUser({ email, passwordHash, displayName: name.trim() });
    const { token, maxAgeMs } = await auth.startSession(user.id);
    setSessionCookie(res, token, maxAgeMs);
    res.status(201).json({ user });
  } catch (err) {
    if (err.code === "23505") {
      return res.status(409).json({ error: "Пользователь с таким email уже существует" });
    }
    console.error("/api/auth/register:", err.message);
    res.status(500).json({ error: "Не удалось зарегистрироваться" });
  }
});

app.post("/api/auth/login", async (req, res) => {
  if (!auth.isAuthEnabled()) {
    return res.status(503).json({ error: "Аккаунты недоступны: не настроена база данных" });
  }
  const { email, password } = req.body ?? {};
  if (!email || !password) {
    return res.status(400).json({ error: "Укажите email и пароль" });
  }
  const user = await db.findUserByEmail(email);
  if (!user || !(await auth.verifyPassword(password, user.password_hash))) {
    return res.status(401).json({ error: "Неверный email или пароль" });
  }
  const { token, maxAgeMs } = await auth.startSession(user.id);
  setSessionCookie(res, token, maxAgeMs);
  res.json({ user: { id: user.id, email: user.email, name: user.name } });
});

app.post("/api/auth/logout", async (req, res) => {
  await auth.endSession(req).catch(() => {});
  res.clearCookie(auth.SESSION_COOKIE);
  res.json({ ok: true });
});

app.get("/api/auth/me", async (req, res) => {
  if (!auth.isAuthEnabled()) return res.json({ user: null });
  const user = await auth.getRequestUser(req);
  res.json({ user: user ? { id: user.id, email: user.email, name: user.name } : null });
});

// --- Лайки и плейлисты (только для авторизованных) ---

// Стабильный идентификатор трека: Deezer ID, иначе ключ «title|artist».
function trackId(track) {
  return track?.deezerId != null ? String(track.deezerId) : `${track.title}|${track.artist}`;
}

app.get("/api/likes", auth.requireUser, async (req, res) => {
  res.json(await db.getLikes(req.user.id));
});

app.post("/api/likes", auth.requireUser, async (req, res) => {
  const { track } = req.body ?? {};
  if (!track?.title || !track?.artist) {
    return res.status(400).json({ error: "Нужен объект track" });
  }
  await db.addLike(req.user.id, trackId(track), track);
  // recsys: лайк — самый сильный сигнал (вес ×3), трек идёт на обогащение.
  canon
    .canonizeTrack(track)
    .then(async (cid) => {
      await db.upsertInteraction(req.user.id, cid, 3.0);
      await db.enqueueEnrichment(cid);
    })
    .catch((err) => console.error("recsys(like):", err.message));
  res.status(201).json({ ok: true });
});

app.delete("/api/likes/:trackId", auth.requireUser, async (req, res) => {
  await db.removeLike(req.user.id, req.params.trackId);
  // recsys: снятие лайка обнуляет вес взаимодействия, иначе трек навсегда
  // остаётся якорем «похоже на …» в рекомендациях.
  await db.clearInteractionByTrackKey(req.user.id, req.params.trackId).catch((err) =>
    console.error("recsys(unlike):", err.message),
  );
  res.json({ ok: true });
});

app.get("/api/playlists", auth.requireUser, async (req, res) => {
  res.json(await db.getPlaylists(req.user.id));
});

app.post("/api/playlists", auth.requireUser, async (req, res) => {
  const name = (req.body?.name ?? "").trim();
  if (!name) {
    return res.status(400).json({ error: "Укажите название плейлиста" });
  }
  res.status(201).json(await db.createPlaylist(req.user.id, name));
});

app.delete("/api/playlists/:id", auth.requireUser, async (req, res) => {
  const ok = await db.deletePlaylist(req.user.id, Number(req.params.id));
  if (!ok) return res.status(404).json({ error: "Плейлист не найден" });
  res.json({ ok: true });
});

app.get("/api/playlists/:id", auth.requireUser, async (req, res) => {
  const id = Number(req.params.id);
  // Владелец и участники — всегда; чужой открытый — если владелец в друзьях.
  const data = await db.getPlaylistTracks(req.user.id, id);
  if (!data) return res.status(404).json({ error: "Плейлист не найден" });
  res.json(data);
});

app.post("/api/playlists/:id/tracks", auth.requireUser, async (req, res) => {
  const { track } = req.body ?? {};
  if (!track?.title || !track?.artist) {
    return res.status(400).json({ error: "Нужен объект track" });
  }
  const ok = await db.addPlaylistTrack(req.user.id, Number(req.params.id), trackId(track), track);
  if (!ok) return res.status(403).json({ error: "Нет прав на добавление треков в этот плейлист" });
  res.status(201).json({ ok: true });
});

app.delete("/api/playlists/:id/tracks/:trackId", auth.requireUser, async (req, res) => {
  const playlistId = Number(req.params.id);
  const { trackId: rmTrackId } = req.params;
  // Если это собственное «Скачанное» — после удаления трека чистим и файл.
  let downloadedCard = null;
  if (isDbEnabled()) {
    try {
      const playlists = await db.getPlaylists(req.user.id);
      const pl = playlists.find(
        (p) => p.id === playlistId && p.name === DOWNLOADED_PLAYLIST && p.isOwner,
      );
      if (pl) {
        const detail = await db.getPlaylistTracks(req.user.id, playlistId);
        downloadedCard =
          detail?.tracks.find((t) => t.trackId === rmTrackId)?.track ?? null;
      }
    } catch (err) {
      console.error("БД: не удалось прочитать «Скачанное»:", err.message);
    }
  }
  const result = await db.removePlaylistTrack(req.user.id, playlistId, rmTrackId);
  if (result === "forbidden") {
    return res.status(403).json({ error: "Нет прав на удаление треков из этого плейлиста" });
  }
  if (result === "not_found") {
    return res.status(404).json({ error: "Трек не найден в плейлисте" });
  }
  if (downloadedCard?.title) {
    try {
      // Файл удаляем, только если он не остался в «Скачанном» других users.
      if (!(await db.isDownloadedElsewhere(rmTrackId, req.user.id))) {
        const file =
          (await findLocalAudioFile(downloadedCard.title, downloadedCard.artist));
        if (file) await unlink(file).catch(() => {});
        await db
          .setAudioPath(downloadedCard.title, downloadedCard.artist ?? "", null)
          .catch(() => {});
      }
    } catch (err) {
      console.error("Не удалось удалить файл из media:", err.message);
    }
  }
  res.json({ ok: true });
});

// --- Совместные плейлисты: участники и их права (только владелец) ---

app.get("/api/playlists/:id/members", auth.requireUser, async (req, res) => {
  const members = await db.getPlaylistMembers(req.user.id, Number(req.params.id));
  if (!members) return res.status(404).json({ error: "Плейлист не найден" });
  res.json(members);
});

// Добавить друга участником (или обновить права существующего).
app.post("/api/playlists/:id/members", auth.requireUser, async (req, res) => {
  const userId = Number(req.body?.userId);
  if (!userId) return res.status(400).json({ error: "Нужен userId участника" });
  const rights = {
    canAdd: Boolean(req.body?.canAdd ?? true),
    canRemove: Boolean(req.body?.canRemove ?? false),
  };
  const ok = await db.addPlaylistMember(req.user.id, Number(req.params.id), userId, rights);
  if (!ok) {
    return res.status(404).json({ error: "Плейлист не найден или пользователь не у вас в друзьях" });
  }
  res.status(201).json({ ok: true });
});

// Редактирование прав участника.
app.patch("/api/playlists/:id/members/:userId", auth.requireUser, async (req, res) => {
  const rights = {
    canAdd: Boolean(req.body?.canAdd),
    canRemove: Boolean(req.body?.canRemove),
  };
  const ok = await db.updatePlaylistMember(
    req.user.id,
    Number(req.params.id),
    Number(req.params.userId),
    rights,
  );
  if (!ok) return res.status(404).json({ error: "Участник не найден" });
  res.json({ ok: true });
});

app.delete("/api/playlists/:id/members/:userId", auth.requireUser, async (req, res) => {
  const ok = await db.removePlaylistMember(
    req.user.id,
    Number(req.params.id),
    Number(req.params.userId),
  );
  if (!ok) return res.status(404).json({ error: "Участник не найден" });
  res.json({ ok: true });
});

// --- Социальный модуль: профиль, статистика, друзья ---

// Фото любимых исполнителей профиля — из Deezer, с кэшем в памяти процесса.
const artistPhotoCache = new Map(); // name -> photo | null

async function artistPhoto(name) {
  if (artistPhotoCache.has(name)) return artistPhotoCache.get(name);
  let photo = null;
  try {
    photo = (await findArtistDeezer(name))?.photo ?? null;
  } catch {
    // Deezer недоступен — чип останется без фото.
  }
  artistPhotoCache.set(name, photo);
  return photo;
}

async function withArtistPhotos(profile) {
  const top = profile?.stats?.topArtists;
  if (!top?.length) return profile;
  profile.stats.topArtists = await Promise.all(
    top.map(async (a) => ({ ...a, photo: await artistPhoto(a.artist) })),
  );
  return profile;
}

// Своя страница профиля: код дружбы, статистика, открытые плейлисты, друзья.
app.get("/api/profile", auth.requireUser, async (req, res) => {
  const profile = await db.getOwnProfile(req.user.id);
  if (!profile) return res.status(404).json({ error: "Пользователь не найден" });
  res.json(await withArtistPhotos(profile));
});

// Учёт прослушивания: фронт шлёт накопленные секунды воспроизведения.
app.post("/api/listen", auth.requireUser, async (req, res) => {
  const { track, seconds } = req.body ?? {};
  const sec = Math.round(Number(seconds));
  if (!track?.title || !track?.artist || !Number.isFinite(sec) || sec < 1 || sec > 600) {
    return res.status(400).json({ error: "Нужны track и seconds (1..600)" });
  }
  await db.recordListen(req.user.id, trackId(track), track, sec);
  // recsys: вес = доля прослушанного; skip (<15% длительности) — вес 0.
  const durationSec = track.durationMs ? track.durationMs / 1000 : null;
  const weight = durationSec
    ? (sec < durationSec * 0.15 ? 0 : Math.min(sec / durationSec, 1))
    : 0.5;
  canon
    .canonizeTrack(track)
    .then(async (cid) => {
      await db.upsertInteraction(req.user.id, cid, weight);
      if (weight > 0) await db.enqueueEnrichment(cid);
    })
    .catch((err) => console.error("recsys(listen):", err.message));
  res.status(202).json({ ok: true });
});

// Готовые рекомендации (офлайн-джоба пишет в таблицу recommendations).
app.get("/api/recommendations", auth.requireUser, async (req, res) => {
  res.json(await db.getRecommendations(req.user.id));
});

// «Встряхнуть рекомендации»: онлайн-пересчёт с новой выборкой.
app.post("/api/recommendations/shake", auth.requireUser, async (req, res) => {
  const fresh = await db.shakeRecommendations(req.user.id);
  if (!fresh) {
    return res.status(404).json({
      error: "Пока нечего встряхивать — лайкните несколько треков",
    });
  }
  res.json(await db.getRecommendations(req.user.id));
});

// --- Режим «Волна»: бесконечная персональная лента (recsys_spec.md §5.8) ---

app.get("/api/wave/next", auth.requireUser, async (req, res) => {
  const track = await db.getWaveNext(req.user.id);
  if (!track) {
    return res.status(404).json({
      error: "Волна пока пуста — лайкните несколько треков и обучите модель (train.py all)",
    });
  }
  res.json(track);
});

// Сброс сеансового состояния волны (вызывается при открытии «Моей волны»).
app.post("/api/wave/session", auth.requireUser, async (req, res) => {
  db.resetWaveSession(req.user.id);
  res.json({ ok: true });
});

app.post("/api/wave/event", auth.requireUser, async (req, res) => {
  const { canonicalId, action } = req.body ?? {};
  const allowed = ["play", "like", "skip", "session_like", "session_neutral", "session_dislike"];
  if (!canonicalId || !allowed.includes(action)) {
    return res.status(400).json({
      error: `Нужны canonicalId и action (${allowed.join("|")})`,
    });
  }
  await db.addWaveEvent(req.user.id, canonicalId, action);
  res.json({ ok: true });
});

// Префетч волны: для текущего трека просчитывает следующий трек для всех
// трёх исходов кнопки «Далее» и параллельно прогревает резолв потоков
// (videoId + googlevideo URL в кэше downloader), чтобы по нажатию трек
// стартовал мгновенно. Ничего не персистит.
app.post("/api/wave/prefetch", auth.requireUser, async (req, res) => {
  const { canonicalId } = req.body ?? {};
  if (!canonicalId || typeof canonicalId !== "string"
      || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(canonicalId)) {
    return res.status(400).json({ error: "Нужен canonicalId текущего трека (UUID)" });
  }
  const result = await db.getWavePrefetch(req.user.id, canonicalId);
  const tracks = [result.like, result.neutral, result.dislike].filter(Boolean);
  await Promise.allSettled(
    tracks.map((t) => resolveByQuery(`${t.title} ${t.artist}`, t.title, t.artist)),
  );
  res.json(result);
});

app.get("/api/friends", auth.requireUser, async (req, res) => {
  res.json(await db.getFriends(req.user.id));
});

// Отправка заявки в друзья по коду. Если встречная заявка уже есть —
// она принимается автоматически, и дружба сразу взаимная.
app.post("/api/friends", auth.requireUser, async (req, res) => {
  const code = (req.body?.code ?? "").trim();
  if (!/^[0-9a-fA-F]{8}$/.test(code)) {
    return res.status(400).json({ error: "Код — 8 hex-символов, например a1b2c3d4" });
  }
  const result = await db.sendFriendRequest(req.user.id, code);
  switch (result.status) {
    case "not_found":
      return res.status(404).json({ error: "Пользователь с таким кодом не найден" });
    case "self":
      return res.status(400).json({ error: "Нельзя добавить в друзья самого себя" });
    case "already":
      return res.status(409).json({ error: "Этот пользователь уже у вас в друзьях" });
    case "sent_already":
      return res.status(409).json({ error: "Заявка этому пользователю уже отправлена" });
    case "accepted":
      return res.status(201).json({ status: "accepted", friend: result.friend });
    default:
      return res.status(201).json({ status: "sent", friend: result.friend });
  }
});

// Заявки в друзья: входящие и исходящие.
app.get("/api/friend-requests", auth.requireUser, async (req, res) => {
  res.json(await db.getFriendRequests(req.user.id));
});

app.post("/api/friend-requests/:id/accept", auth.requireUser, async (req, res) => {
  const friend = await db.acceptFriendRequest(req.user.id, Number(req.params.id));
  if (!friend) return res.status(404).json({ error: "Заявка не найдена" });
  res.json({ friend });
});

app.post("/api/friend-requests/:id/reject", auth.requireUser, async (req, res) => {
  const ok = await db.rejectFriendRequest(req.user.id, Number(req.params.id));
  if (!ok) return res.status(404).json({ error: "Заявка не найдена" });
  res.json({ ok: true });
});

app.delete("/api/friends/:friendId", auth.requireUser, async (req, res) => {
  const ok = await db.removeFriend(req.user.id, Number(req.params.friendId));
  if (!ok) return res.status(404).json({ error: "Друг не найден" });
  res.json({ ok: true });
});

// Профиль друга: статистика и открытые плейлисты (только если он у вас в друзьях).
app.get("/api/friends/:friendId", auth.requireUser, async (req, res) => {
  const profile = await db.getFriendProfile(req.user.id, Number(req.params.friendId));
  if (!profile) return res.status(403).json({ error: "Этот пользователь не у вас в друзьях" });
  res.json(await withArtistPhotos(profile));
});

// --- Мессенджер: история и список бесед (отправка и push — через /ws) ---

// Список бесед: по каждому другу последнее сообщение + непрочитанные.
app.get("/api/messages", auth.requireUser, async (req, res) => {
  const [conversations, unreadTotal] = await Promise.all([
    db.getConversationList(req.user.id),
    db.getUnreadTotal(req.user.id),
  ]);
  res.json({ conversations, unreadTotal });
});

// История переписки с другом (до `before` — для подгрузки старых).
app.get("/api/messages/:friendId", auth.requireUser, async (req, res) => {
  const friendId = Number(req.params.friendId);
  if (!(await db.areFriends(req.user.id, friendId))) {
    return res.status(403).json({ error: "Этот пользователь не у вас в друзьях" });
  }
  res.json(await db.getConversation(req.user.id, friendId));
});

// Отметить переписку прочитанной (REST-фолбэк; основной путь — WS read).
app.post("/api/messages/:friendId/read", auth.requireUser, async (req, res) => {
  const friendId = Number(req.params.friendId);
  const updated = await db.markConversationRead(req.user.id, friendId);
  notifyRead(req.user.id, friendId); // отправителю — «прочитано» по сокету
  res.json({ ok: true, updated });
});

// «Поделиться плейлистом»: публичные плейлисты видны друзьям в профиле.
app.patch("/api/playlists/:id", auth.requireUser, async (req, res) => {
  const isPublic = Boolean(req.body?.isPublic);
  const ok = await db.setPlaylistPublic(req.user.id, Number(req.params.id), isPublic);
  if (!ok) return res.status(404).json({ error: "Плейлист не найден" });
  res.json({ ok: true, isPublic });
});

// --- Комнаты «Угадай мелодию» ---

app.post("/api/rooms", auth.requireUser, async (req, res) => {
  const name = (req.body?.name ?? "").trim();
  const playlistId = Number(req.body?.playlistId);
  if (!name || !playlistId) {
    return res.status(400).json({ error: "Нужны название и плейлист" });
  }
  const room = await db.createRoom(req.user.id, name, playlistId);
  if (!room) return res.status(404).json({ error: "Плейлист не найден" });
  res.status(201).json(room);
});

app.get("/api/rooms", auth.requireUser, async (req, res) => {
  const [mine, friends] = await Promise.all([
    db.getMyRooms(req.user.id),
    db.getFriendRooms(req.user.id),
  ]);
  res.json({ mine, friends });
});

app.patch("/api/rooms/:id", auth.requireUser, async (req, res) => {
  const ok = await db.setRoomPublic(req.user.id, Number(req.params.id), Boolean(req.body?.isPublic));
  if (!ok) return res.status(404).json({ error: "Комната не найдена" });
  res.json({ ok: true, isPublic: Boolean(req.body?.isPublic) });
});

app.delete("/api/rooms/:id", auth.requireUser, async (req, res) => {
  const ok = await db.deleteRoom(req.user.id, Number(req.params.id));
  if (!ok) return res.status(404).json({ error: "Комната не найдена" });
  res.json({ ok: true });
});

// Комната для игры: треки плейлиста + лидерборд. Доступ: владелец
// или друг при is_public.
app.get("/api/rooms/:id", auth.requireUser, async (req, res) => {
  const room = await db.getRoomForPlayer(req.user.id, Number(req.params.id));
  if (!room) return res.status(404).json({ error: "Комната не найдена или недоступна" });
  const [leaderboard, myResult] = await Promise.all([
    db.getLeaderboard(room.id),
    db.getMyRoomResult(req.user.id, room.id),
  ]);
  res.json({ ...room, leaderboard, myResult });
});

// Отрывок 20 с для игры: скачивается при первом запросе, дальше из кэша.
app.post("/api/rooms/:id/clip", auth.requireUser, async (req, res) => {
  const room = await db.getRoomForPlayer(req.user.id, Number(req.params.id));
  if (!room) return res.status(404).json({ error: "Комната не найдена или недоступна" });
  const { track } = req.body ?? {};
  if (!track?.title || !track?.artist) {
    return res.status(400).json({ error: "Нужен объект track" });
  }
  try {
    const query = [track.title, track.artist].filter(Boolean).join(" - ");
    const result = await downloadClipByQuery(query, track.title, track.artist);
    if (!result) return res.status(404).json({ error: "Трек не найден в YouTube Music" });
    const rel = result.mp3Path.replace(/^media\//, "");
    res.json({ clipUrl: `/media/${rel.split("/").map(encodeURIComponent).join("/")}` });
  } catch (err) {
    console.error("/api/rooms/:id/clip:", err.message);
    res.status(502).json({ error: "Не удалось скачать отрывок" });
  }
});

// Результат прохождения: перезаписывается только лучший.
app.post("/api/rooms/:id/result", auth.requireUser, async (req, res) => {
  const room = await db.getRoomForPlayer(req.user.id, Number(req.params.id));
  if (!room) return res.status(404).json({ error: "Комната не найдена или недоступна" });
  const guessed = Math.round(Number(req.body?.guessed));
  const missed = Math.round(Number(req.body?.missed));
  const durationMs = Math.round(Number(req.body?.durationMs));
  if (
    !Number.isFinite(guessed) || guessed < 0 ||
    !Number.isFinite(missed) || missed < 0 ||
    !Number.isFinite(durationMs) || durationMs < 0 ||
    guessed + missed > room.tracks.length
  ) {
    return res.status(400).json({ error: "Некорректный результат" });
  }
  await db.saveRoomResult(req.user.id, room.id, { guessed, missed, durationMs, details: sanitizeDetails(req.body?.details, guessed + missed) });
  res.json({ leaderboard: await db.getLeaderboard(room.id) });
});

/** Поэтапный разбор игры: [{title, artist, ms|null}] — валидация и обрезка. */
function sanitizeDetails(input, maxLen) {
  if (!Array.isArray(input)) return null;
  const out = [];
  for (const d of input.slice(0, maxLen)) {
    const raw = d?.ms;
    const ms = raw == null || raw === "" ? NaN : Number(raw);
    out.push({
      title: String(d?.title ?? "").slice(0, 300),
      artist: String(d?.artist ?? "").slice(0, 300),
      ms: Number.isFinite(ms) && ms >= 0 ? Math.round(ms) : null,
    });
  }
  return out;
}

// --- Старт: поднимаем схему БД (если включена), затем слушаем порт ---
if (isDbEnabled()) {
  try {
    await initSchema();
    console.log("БД: схема PostgreSQL применена");
  } catch (err) {
    console.error("БД: не удалось применить схему —", err.message);
    process.exit(1);
  }
} else {
  console.log("DATABASE_URL не задан — работа без БД (только внешние API)");
}

const server = http.createServer(app);
initChat(server); // WebSocket-мессенджер на /ws
server.listen(PORT, () => {
  console.log(`Сервер: http://localhost:${PORT}`);
});
