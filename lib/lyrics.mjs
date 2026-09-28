/**
 * LRCLIB: синхронные (LRC) и обычные тексты песен.
 * GET /api/get требует artist_name + track_name, желательно duration (сек, допуск ±2).
 * При 404 с duration повторяем запрос без него.
 */

const LRCLIB_BASE = "https://lrclib.net";
const USER_AGENT = "test-api-demo/1.0 (https://example.com)";

async function fetchLyrics(params) {
  const url = new URL(`${LRCLIB_BASE}/api/get`);
  for (const [key, value] of Object.entries(params)) {
    if (value != null) url.searchParams.set(key, String(value));
  }
  const res = await fetch(url, { headers: { "User-Agent": USER_AGENT } });
  if (res.status === 404) return null;
  if (!res.ok) {
    throw new Error(`LRCLIB ответил ${res.status}`);
  }
  return res.json();
}

export async function getLyrics({ artist, track, durationSec }) {
  let data = await fetchLyrics({
    artist_name: artist,
    track_name: track,
    duration: durationSec,
  });
  if (!data && durationSec != null) {
    // Длительность из MusicBrainz может не совпасть с базой LRCLIB — пробуем без неё.
    data = await fetchLyrics({ artist_name: artist, track_name: track });
  }
  if (!data) {
    return { synced: null, plain: null, refDuration: null };
  }
  return {
    synced: data.syncedLyrics ?? null,
    plain: data.plainLyrics ?? null,
    instrumental: data.instrumental ?? false,
    // Длительность эталонной записи LRCLIB (сек) — нужна фронтенду,
    // чтобы скорректировать сдвиг таймкодов под скачанное аудио.
    refDuration: data.duration ?? null,
  };
}
