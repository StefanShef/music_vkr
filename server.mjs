/**
 * Веб-сервер агрегатора музыкальных API.
 *
 *   GET  /api/tracks   — треки из MusicBrainz + обложки (CAA -> Deezer) + фото исполнителя (Deezer)
 *   GET  /api/lyrics   — текст из LRCLIB (?artist=&track=&duration=)
 *   POST /api/download — скачивание через YouTube Music + yt-dlp -> { audioUrl }
 *
 * Запуск: .tools/node/bin/node server.mjs  (порт 3000)
 */

import express from "express";

import { searchRecordings } from "./lib/musicbrainz.mjs";
import { resolveCover, fetchArtistPhoto } from "./lib/covers.mjs";
import { fetchTopTracks } from "./lib/chart.mjs";
import { getLyrics } from "./lib/lyrics.mjs";
import { downloadByQuery, MEDIA_DIR, sanitizeFilename } from "./lib/downloader.mjs";

const PORT = 3000;
const CACHE_TTL_MS = 60 * 60 * 1000; // 1 час

const app = express();
app.use(express.json());
app.use(express.static("public"));
app.use("/media", express.static(MEDIA_DIR));

// --- Кэш списка треков (резолвинг обложек медленный, дёргаем API редко) ---
let tracksCache = { at: 0, data: null };
let chartCache = { at: 0, data: null };

app.get("/api/chart", async (_req, res) => {
  try {
    if (!chartCache.data || Date.now() - chartCache.at > CACHE_TTL_MS) {
      chartCache = { at: Date.now(), data: await fetchTopTracks(20) };
    }
    res.json(chartCache.data);
  } catch (err) {
    console.error("/api/chart:", err.message);
    res.status(502).json({ error: "Не удалось получить чарт Deezer" });
  }
});

async function buildTrackList() {
  const recordings = await searchRecordings();
  const tracks = [];

  // Последовательно: вежливая нагрузка на Cover Art Archive и Deezer.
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

app.get("/api/tracks", async (_req, res) => {
  try {
    if (!tracksCache.data || Date.now() - tracksCache.at > CACHE_TTL_MS) {
      tracksCache = { at: Date.now(), data: await buildTrackList() };
    }
    res.json(tracksCache.data);
  } catch (err) {
    console.error("/api/tracks:", err.message);
    res.status(502).json({ error: "Не удалось получить треки из MusicBrainz" });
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
    const query = [artist, title].filter(Boolean).join(" ");
    const result = await downloadByQuery(query);
    if (!result) {
      return res.status(404).json({ error: "Трек не найден в YouTube Music" });
    }
    const filename = `${sanitizeFilename(result.track.name)}.mp3`;
    res.json({ audioUrl: `/media/${encodeURIComponent(filename)}` });
  } catch (err) {
    console.error("/api/download:", err.message);
    res.status(502).json({ error: "Не удалось скачать трек" });
  }
});

app.listen(PORT, () => {
  console.log(`Сервер: http://localhost:${PORT}`);
});
