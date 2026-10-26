/**
 * Обложки: Cover Art Archive -> фолбэк Deezer.
 * Фото исполнителя: Deezer.
 * CAA нередко отвечает 404 даже на известные релизы — фолбэк обязателен.
 */

const CAA_BASE = "https://coverartarchive.org";
const DEEZER_BASE = "https://api.deezer.com";
const USER_AGENT = "test-api-demo/1.0 (https://example.com)";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function fetchCaaFront(mbid, kind = "release") {
  const res = await fetch(`${CAA_BASE}/${kind}/${mbid}/front`, {
    headers: { "User-Agent": USER_AGENT },
    redirect: "manual",
  });
  // Успех — 307-редирект на archive.org с прямой ссылкой на картинку.
  if (res.status >= 300 && res.status < 400) {
    return res.headers.get("location");
  }
  return null; // 404 и прочее — обложки в архиве нет
}

async function searchDeezer(query) {
  const url = new URL(`${DEEZER_BASE}/search`);
  url.searchParams.set("q", query); // свободный текст: строгий синтаксис artist:"..." album:"..." отдаёт пусто
  url.searchParams.set("limit", "1");
  const res = await fetch(url);
  if (!res.ok) return null;
  const data = await res.json();
  return data.data?.[0] ?? null;
}

/**
 * Обложка трека: сначала CAA по MBID релиза, при 404 — Deezer по «исполнитель + альбом».
 * Возвращает { coverUrl, coverSource, artistPhoto }.
 */
export async function resolveCover({ releaseMbid, artist, album }) {
  if (releaseMbid) {
    const caaUrl = await fetchCaaFront(releaseMbid);
    await sleep(300); // вежливая задержка для CAA
    if (caaUrl) {
      return { coverUrl: caaUrl, coverSource: "caa", artistPhoto: null };
    }
  }

  const query = [artist, album].filter(Boolean).join(" ");
  const hit = query ? await searchDeezer(query) : null;
  return {
    coverUrl: hit?.album?.cover_big ?? null,
    coverSource: hit ? "deezer" : null,
    artistPhoto: hit?.artist?.picture_medium ?? null,
  };
}

/** Фото исполнителя по имени (Deezer). */
export async function fetchArtistPhoto(artist) {
  const hit = await searchDeezer(artist);
  return hit?.artist?.picture_medium ?? null;
}

/**
 * Обложка альбома по release-group MBID (CAA), при 404 — Deezer.
 * Возвращает { coverUrl, coverSource }.
 */
export async function resolveAlbumCover({ rgMbid, artist, album }) {
  if (rgMbid) {
    const caaUrl = await fetchCaaFront(rgMbid, "release-group");
    await sleep(300);
    if (caaUrl) {
      return { coverUrl: caaUrl, coverSource: "caa" };
    }
  }
  const query = [artist, album].filter(Boolean).join(" ");
  const hit = query ? await searchDeezer(query) : null;
  return {
    coverUrl: hit?.album?.cover_big ?? null,
    coverSource: hit ? "deezer" : null,
  };
}
