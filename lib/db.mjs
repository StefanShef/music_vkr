/**
 * Слой работы с PostgreSQL.
 *
 * БД включается переменной окружения DATABASE_URL. Без неё приложение
 * работает в режиме «только API» (удобно для локальной разработки).
 *
 * Храним карточки треков из внешних API: при успешной выборке
 * данные upsert'ятся, при недоступности API — читаются из БД.
 */

import { readFile } from "node:fs/promises";
import pg from "pg";

const { Pool } = pg;

let pool = null;

export function isDbEnabled() {
  return Boolean(process.env.DATABASE_URL);
}

function getPool() {
  if (!pool) {
    pool = new Pool({ connectionString: process.env.DATABASE_URL });
  }
  return pool;
}

export async function initSchema() {
  const sql = await readFile(new URL("../db/schema.sql", import.meta.url), "utf8");
  await getPool().query(sql);
}

async function upsertArtist(client, { name, photoUrl }) {
  const { rows } = await client.query(
    `INSERT INTO artists (name, photo_url)
     VALUES ($1, $2)
     ON CONFLICT (name) DO UPDATE
       SET photo_url = COALESCE(EXCLUDED.photo_url, artists.photo_url)
     RETURNING id`,
    [name, photoUrl],
  );
  return rows[0].id;
}

async function upsertAlbum(client, { title, artistId, releaseMbid, coverUrl, coverSource, date }) {
  const { rows } = await client.query(
    `INSERT INTO albums (title, artist_id, release_mbid, cover_url, cover_source, release_date)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (title, artist_id) DO UPDATE
       SET release_mbid = COALESCE(EXCLUDED.release_mbid, albums.release_mbid),
           cover_url    = COALESCE(EXCLUDED.cover_url, albums.cover_url),
           cover_source = COALESCE(EXCLUDED.cover_source, albums.cover_source),
           release_date = COALESCE(EXCLUDED.release_date, albums.release_date)
     RETURNING id`,
    [title, artistId, releaseMbid, coverUrl, coverSource, date],
  );
  return rows[0].id;
}

async function upsertTrack(client, track, { artistId, albumId }) {
  const values = [
    track.mbid,
    track.title,
    artistId,
    albumId,
    track.durationMs ?? null,
    track.source,
    track.rank ?? null,
    track.score ?? null,
  ];
  // Два пути upsert'а: по MBID (MusicBrainz) либо по естественному ключу
  // (title, artist, source) — для записей чарта Deezer без MBID.
  const conflict = track.mbid ? "(mbid)" : "(title, artist_id, source)";
  await client.query(
    `INSERT INTO tracks (mbid, title, artist_id, album_id, duration_ms, source, rank, score)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     ON CONFLICT ${conflict} DO UPDATE
       SET album_id    = COALESCE(EXCLUDED.album_id, tracks.album_id),
           duration_ms = COALESCE(EXCLUDED.duration_ms, tracks.duration_ms),
           rank        = COALESCE(EXCLUDED.rank, tracks.rank),
           score       = COALESCE(EXCLUDED.score, tracks.score),
           updated_at  = now()`,
    values,
  );
}

/**
 * Сохраняет карточки треков (формат /api/tracks и /api/chart) в БД
 * одной транзакцией.
 */
export async function saveTracks(tracks, source) {
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    for (const track of tracks) {
      const artistId = await upsertArtist(client, { name: track.artist, photoUrl: track.artistPhoto });
      const albumId = track.album
        ? await upsertAlbum(client, {
            title: track.album,
            artistId,
            releaseMbid: track.releaseMbid,
            coverUrl: track.coverUrl,
            coverSource: track.coverSource,
            date: track.date,
          })
        : null;
      await upsertTrack(client, { ...track, source }, { artistId, albumId });
    }
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

/** Читает карточки треков заданного источника ('musicbrainz' | 'deezer-chart'). */
export async function getTracksBySource(source) {
  const { rows } = await getPool().query(
    `SELECT t.mbid,
            t.title,
            t.duration_ms   AS "durationMs",
            t.rank,
            t.score,
            t.audio_path    AS "audioPath",
            a.name          AS artist,
            a.photo_url     AS "artistPhoto",
            al.title        AS album,
            al.release_mbid AS "releaseMbid",
            al.cover_url    AS "coverUrl",
            al.cover_source AS "coverSource",
            al.release_date AS date
     FROM tracks t
     JOIN artists a ON a.id = t.artist_id
     LEFT JOIN albums al ON al.id = t.album_id
     WHERE t.source = $1
     ORDER BY t.rank ASC NULLS LAST, t.score DESC NULLS LAST, t.id`,
    [source],
  );
  return rows;
}

/** Отмечает трек как скачанный (по названию и исполнителю). */
export async function setAudioPath(title, artist, audioPath) {
  await getPool().query(
    `UPDATE tracks SET audio_path = $3, updated_at = now()
     FROM artists a
     WHERE tracks.artist_id = a.id
       AND tracks.title = $1 AND a.name = $2`,
    [title, artist, audioPath],
  );
}
