/**
 * Deezer Chart: реальный текущий топ треков.
 * GET https://api.deezer.com/chart/0/tracks — без ключа, с полем rank.
 * Обложка и фото исполнителя уже включены в ответ (coverSource всегда "deezer").
 */

const DEEZER_BASE = "https://api.deezer.com";

export async function fetchTopTracks(limit = 20) {
  const url = new URL(`${DEEZER_BASE}/chart/0/tracks`);
  url.searchParams.set("limit", String(limit));

  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Deezer chart ответил ${res.status}`);
  }
  const data = await res.json();

  return (data.data || []).map((t) => ({
    mbid: null,
    deezerId: t.id,
    rank: t.rank ?? null,
    title: t.title,
    artist: t.artist?.name ?? "Unknown",
    durationMs: t.duration ? t.duration * 1000 : null,
    releaseMbid: null,
    album: t.album?.title ?? null,
    date: null,
    coverUrl: t.album?.cover_big ?? null,
    coverSource: "deezer",
    artistPhoto: t.artist?.picture_medium ?? null,
  }));
}
