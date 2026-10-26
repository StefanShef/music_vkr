/**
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

import { searchRecordings, releaseGroupTracklist } from "./lib/musicbrainz.mjs";
import { findArtistDeezer, artistAlbumsDeezer, artistTopTracksDeezer, albumTracklistDeezer, searchTracksDeezer } from "./lib/deezer.mjs";
import { resolveCover, resolveAlbumCover, fetchArtistPhoto } from "./lib/covers.mjs";
import { fetchTopTracks } from "./lib/chart.mjs";
import { getLyrics } from "./lib/lyrics.mjs";
import { downloadByQuery, MEDIA_DIR, sanitizeFilename } from "./lib/downloader.mjs";
import { isDbEnabled, initSchema, saveTracks, getTracksBySource, setAudioPath } from "./lib/db.mjs";

const PORT = Number(process.env.PORT) || 3000;
const CACHE_TTL_MS = 60 * 60 * 1000; // 1 час

const app = express();
app.use(express.json());
app.use(express.static("public"));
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
    res.json(results.map(({ title, artist, durationMs }) => ({ title, artist, durationMs })));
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

app.post("/api/download", async (req, res) => {
  const { title, artist } = req.body ?? {};
  if (!title) {
    return res.status(400).json({ error: "Нужен параметр title" });
  }
  try {
    // Формат запроса к YouTube Music: «Название - Исполнитель».
    const query = [title, artist].filter(Boolean).join(" - ");
    const result = await downloadByQuery(query, title);
    if (!result) {
      return res.status(404).json({ error: "Трек не найден в YouTube Music" });
    }
    if (isDbEnabled()) {
      await setAudioPath(result.track.name, result.track.artist.name, result.mp3Path).catch((err) =>
        console.error("БД: не удалось записать audio_path:", err.message),
      );
    }
    const filename = `${sanitizeFilename(result.track.name)}.mp3`;
    res.json({ audioUrl: `/media/${encodeURIComponent(filename)}` });
  } catch (err) {
    console.error("/api/download:", err.message);
    res.status(502).json({ error: "Не удалось скачать трек" });
  }
});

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

app.listen(PORT, () => {
  console.log(`Сервер: http://localhost:${PORT}`);
});
