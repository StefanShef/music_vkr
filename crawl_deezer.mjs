/**
 * Краул Deezer: наполнение рекомендационного пула (recsys_spec.md §5.7).
 *
 * BFS от чартовых артистов: топ-треки артиста -> канонизация + очередь
 * обогащения; related-артисты -> в очередь обхода. Плюс жанровые чарты
 * для ширины. Посещённые артисты хранятся в таблице crawl_artists,
 * поэтому повторный запуск продолжает с того же места.
 *
 * Запуск:
 *   docker compose exec app node crawl_deezer.mjs [--tracks 15000] [--depth 3]
 */

import { canonizeTrack } from "./lib/canon.mjs";
import { enqueueEnrichment, getPool } from "./lib/db.mjs";

const DEEZER_BASE = "https://api.deezer.com";
const POLITE_DELAY_MS = 150;
const RELATED_PER_ARTIST = 20;
const TOP_TRACKS_PER_ARTIST = 50;

function argValue(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? Number(process.argv[i + 1]) : fallback;
}

const TARGET_TRACKS = argValue("tracks", 15000);
const MAX_DEPTH = argValue("depth", 3);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function dzGet(path, params = {}, retries = 3) {
  const url = new URL(`${DEEZER_BASE}${path}`);
  for (const [key, value] of Object.entries(params)) {
    url.searchParams.set(key, String(value));
  }
  for (let attempt = 1; attempt <= retries; attempt += 1) {
    try {
      const res = await fetch(url);
      if (res.ok) return res.json();
      throw new Error(`HTTP ${res.status}`);
    } catch (err) {
      if (attempt === retries) throw err;
      await sleep(1000 * attempt);
    }
  }
  return null;
}

async function isArtistCrawled(deezerArtistId) {
  const { rows } = await getPool().query(
    "SELECT 1 FROM crawl_artists WHERE deezer_artist_id = $1",
    [deezerArtistId],
  );
  return rows.length > 0;
}

async function markArtistCrawled(deezerArtistId) {
  await getPool().query(
    "INSERT INTO crawl_artists (deezer_artist_id) VALUES ($1) ON CONFLICT DO NOTHING",
    [deezerArtistId],
  );
}

async function canonizeDeezerTrack(t) {
  const track = {
    deezerId: t.id,
    title: t.title,
    artist: t.artist?.name ?? "Unknown",
    album: t.album?.title ?? null,
    durationMs: t.duration ? t.duration * 1000 : null,
    coverUrl: t.album?.cover_big ?? null,
  };
  const cid = await canonizeTrack(track);
  await enqueueEnrichment(cid);
}

async function seedArtists() {
  const seeds = new Map(); // deezerArtistId -> depth
  const chart = await dzGet("/chart/0/artists", { limit: 50 }).catch(() => null);
  for (const a of chart?.data ?? []) seeds.set(a.id, 0);
  // Жанровые чарты: артисты и треки разных сцен, не только глобальный топ.
  const genres = await dzGet("/genre").catch(() => null);
  for (const g of (genres?.data ?? []).slice(0, 15)) {
    const gc = await dzGet(`/chart/${g.id}/artists`, { limit: 20 }).catch(() => null);
    for (const a of gc?.data ?? []) seeds.set(a.id, 0);
    await sleep(POLITE_DELAY_MS);
  }
  return [...seeds.entries()];
}

async function main() {
  console.log(`[crawl] цель: ${TARGET_TRACKS} треков, глубина ${MAX_DEPTH}`);
  let queue = await seedArtists();
  console.log(`[crawl] стартовых артистов: ${queue.length}`);

  let canonized = 0;
  let artistsDone = 0;
  let skipped = 0;

  while (queue.length > 0 && canonized < TARGET_TRACKS) {
    const [artistId, depth] = queue.shift();
    if (await isArtistCrawled(artistId)) {
      skipped += 1;
      continue;
    }
    try {
      const top = await dzGet(`/artist/${artistId}/top`, { limit: TOP_TRACKS_PER_ARTIST });
      await sleep(POLITE_DELAY_MS);
      for (const t of top?.data ?? []) {
        await canonizeDeezerTrack(t);
        canonized += 1;
        if (canonized >= TARGET_TRACKS) break;
      }
      if (depth < MAX_DEPTH) {
        const related = await dzGet(`/artist/${artistId}/related`, { limit: RELATED_PER_ARTIST });
        await sleep(POLITE_DELAY_MS);
        for (const a of related?.data ?? []) queue.push([a.id, depth + 1]);
      }
      await markArtistCrawled(artistId);
      artistsDone += 1;
      if (artistsDone % 25 === 0) {
        console.log(`[crawl] артистов: ${artistsDone} (пропущено ${skipped}), треков: ${canonized}, очередь: ${queue.length}`);
      }
    } catch (err) {
      console.error(`[crawl] артист ${artistId}: ${err.message}`);
      await sleep(2000);
    }
  }
  console.log(`[crawl] готово: ${artistsDone} артистов, ${canonized} треков канонизировано`);
  await getPool().end();
}

main().catch((err) => {
  console.error("[crawl] фатальная ошибка:", err);
  process.exit(1);
});
