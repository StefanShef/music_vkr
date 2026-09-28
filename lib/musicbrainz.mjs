/**
 * MusicBrainz: поиск треков (recordings) с метаданными.
 * Требования API: заголовок User-Agent, лимит ~1 запрос/с.
 *
 * Оговорка: у MusicBrainz нет метрики популярности. Результаты
 * упорядочены по score релевантности Lucene-поиска — это ближайшее
 * к «популярности», что API отдаёт.
 */

const MB_BASE = "https://musicbrainz.org/ws/2";
const USER_AGENT = "test-api-demo/1.0 (https://example.com)";

// Широкий запрос по умолчанию: записи с популярных тегов.
const DEFAULT_QUERY = "tag:rock OR tag:pop";

export async function searchRecordings(query = DEFAULT_QUERY, limit = 12) {
  const url = new URL(`${MB_BASE}/recording/`);
  url.searchParams.set("query", query);
  url.searchParams.set("fmt", "json");
  url.searchParams.set("limit", String(limit));

  const res = await fetch(url, { headers: { "User-Agent": USER_AGENT } });
  if (!res.ok) {
    throw new Error(`MusicBrainz ответил ${res.status}`);
  }
  const data = await res.json();

  return (data.recordings || []).map((rec) => {
    const artistCredit = rec["artist-credit"]?.[0];
    const release = rec.releases?.[0];
    return {
      mbid: rec.id,
      score: rec.score,
      title: rec.title,
      artist: artistCredit?.artist?.name ?? artistCredit?.name ?? "Unknown",
      durationMs: rec.length ?? null,
      releaseMbid: release?.id ?? null,
      album: release?.title ?? null,
      date: release?.date ?? rec["first-release-date"] ?? null,
    };
  });
}
