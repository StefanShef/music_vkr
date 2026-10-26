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

// MusicBrainz ограничивает ~1 запросом в секунду — throttle на уровне клиента.
let lastRequestAt = 0;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function throttle() {
  const wait = 1100 - (Date.now() - lastRequestAt);
  if (wait > 0) await sleep(wait);
  lastRequestAt = Date.now();
}

async function mbGet(path, params) {
  const url = new URL(`${MB_BASE}${path}`);
  url.searchParams.set("fmt", "json");
  for (const [key, value] of Object.entries(params)) {
    url.searchParams.set(key, String(value));
  }
  // MusicBrainz периодически отвечает 503 — один повтор с паузой.
  for (let attempt = 0; attempt < 2; attempt++) {
    await throttle();
    const res = await fetch(url, { headers: { "User-Agent": USER_AGENT } });
    if (res.ok) return res.json();
    if (res.status < 500 && res.status !== 429) {
      throw new Error(`MusicBrainz ответил ${res.status}`);
    }
    if (attempt === 0) await sleep(2000);
  }
  throw new Error("MusicBrainz недоступен (503)");
}

function mapRecording(rec) {
  const artistCredit = rec["artist-credit"]?.[0];
  const release = rec.releases?.[0];
  return {
    mbid: rec.id,
    score: rec.score ?? null,
    title: rec.title,
    artist: artistCredit?.artist?.name ?? artistCredit?.name ?? "Unknown",
    durationMs: rec.length ?? null,
    releaseMbid: release?.id ?? null,
    album: release?.title ?? null,
    date: release?.date ?? rec["first-release-date"] ?? null,
  };
}

// Широкий запрос по умолчанию: записи с популярных тегов.
const DEFAULT_QUERY = "tag:rock OR tag:pop";

export async function searchRecordings(query = DEFAULT_QUERY, limit = 12) {
  const data = await mbGet("/recording/", { query, limit });
  return (data.recordings || []).map(mapRecording);
}

/** Убирает спецсимволы Lucene из пользовательского ввода. */
function escapeLucene(text) {
  return text.replace(/[+\-&|!(){}[\]^"~?:\\/]/g, " ").replace(/\s+/g, " ").trim();
}

/**
 * Поиск по (части) названия трека. Завершающий `*` даёт префиксное
 * совпадение — подходит и для подсказок автодополнения.
 */
export async function searchRecordingsByTitle(title, limit = 12) {
  const clean = escapeLucene(title);
  if (!clean) return [];
  const results = await searchRecordings(`recording:${clean}*`, limit * 2);
  // MusicBrainz хранит одну песню множеством записей (альбомная, сингловая,
  // ремастер…) — схлопываем по паре «название + исполнитель».
  const seen = new Set();
  return results
    .filter((t) => {
      const key = `${t.title} ${t.artist}`.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, limit);
}

/**
 * Находит исполнителя по имени. Ищет по акцент-нейтральному имени И по
 * алиасам (транслит и пр.): «Valentin Struikalo» найдёт каноничного
 * «Валентин Стрыкало». Возвращает { id, name } или null.
 */
export async function findArtist(name) {
  const clean = escapeLucene(name);
  if (!clean) return null;
  const data = await mbGet("/artist/", {
    query: `artistaccent:"${clean}" OR alias:"${clean}"`,
    limit: 1,
  });
  const artist = data.artists?.[0];
  return artist ? { id: artist.id, name: artist.name } : null;
}

/** Альбомы исполнителя (release-groups типа album, новые первыми). */
export async function artistAlbums(artistMbid, limit = 100) {
  const data = await mbGet("/release-group/", {
    artist: artistMbid,
    type: "album",
    limit,
  });
  return (data["release-groups"] || [])
    .map((rg) => ({
      mbid: rg.id,
      title: rg.title,
      date: rg["first-release-date"] || null,
    }))
    .sort((a, b) => (b.date ?? "").localeCompare(a.date ?? ""));
}

const PAGE_SIZE = 100; // максимум, который отдаёт browse MusicBrainz
const MAX_TRACKS = 1000; // страховочный предел дискографии

/**
 * ПОЛНАЯ дискография исполнителя: постраничный browse recordings.
 * Одноимённые записи (альбомная/сингловая версии и т.п.) схлопываются
 * по названию, чтобы листинг не задваивался. Сортировка по алфавиту.
 */
export async function artistTracks(artistMbid) {
  const all = [];
  let offset = 0;
  for (;;) {
    const data = await mbGet("/recording/", {
      artist: artistMbid,
      limit: PAGE_SIZE,
      offset,
    });
    const recs = (data.recordings || []).map(mapRecording);
    all.push(...recs);
    offset += recs.length;
    // Внимание: у browse-эндпоинта MusicBrainz поле называется recording-count, а не count.
    const total = data["recording-count"] ?? 0;
    if (recs.length < PAGE_SIZE || offset >= total || offset >= MAX_TRACKS) break;
  }

  const seen = new Set();
  return all
    .filter((t) => {
      const key = t.title.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((a, b) => a.title.localeCompare(b.title));
}

/**
 * Треклист альбома по MBID release-group: берём официальный релиз группы
 * (иначе первый) и читаем его дорожки в порядке пластинки.
 */
export async function releaseGroupTracklist(rgMbid) {
  const rel = await mbGet("/release/", { "release-group": rgMbid, limit: 25 });
  const releases = rel.releases || [];
  if (releases.length === 0) return null;

  const official = releases.find((r) => r.status === "Official") ?? releases[0];
  const data = await mbGet(`/release/${official.id}`, { inc: "recordings artist-credits" });

  const tracks = [];
  for (const medium of data.media || []) {
    for (const t of medium.tracks || []) {
      tracks.push({
        position: medium.position > 1 ? `${medium.position}.${t.position}` : t.position,
        title: t.title,
        durationMs: t.length ?? t.recording?.length ?? null,
        mbid: t.recording?.id ?? null,
        artist: t["artist-credit"]?.[0]?.artist?.name ?? t["artist-credit"]?.[0]?.name ?? null,
      });
    }
  }
  return { releaseMbid: official.id, title: data.title, date: data.date ?? null, tracks };
}
