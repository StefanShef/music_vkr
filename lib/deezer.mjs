/**
 * Deezer: фолбэк для исполнителей, которых MusicBrainz не знает
 * (например, под транслитерированным именем из чарта).
 * API публичный, ключ не нужен.
 */

const DEEZER_BASE = "https://api.deezer.com";

async function dzGet(path, params = {}) {
  const url = new URL(`${DEEZER_BASE}${path}`);
  for (const [key, value] of Object.entries(params)) {
    url.searchParams.set(key, String(value));
  }
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Deezer ответил ${res.status}`);
  }
  return res.json();
}

/** Находит исполнителя по имени. Возвращает { id, name, photo } или null. */
export async function findArtistDeezer(name) {
  const data = await dzGet("/search/artist", { q: name, limit: 1 });
  const artist = data.data?.[0];
  return artist ? { id: artist.id, name: artist.name, photo: artist.picture_medium ?? null } : null;
}

/** Альбомы исполнителя (новые первыми). */
export async function artistAlbumsDeezer(artistId, limit = 50) {
  const data = await dzGet(`/artist/${artistId}/albums`, { limit });
  return (data.data || [])
    .map((a) => ({
      mbid: null,
      deezerId: a.id,
      title: a.title,
      date: a.release_date ?? null,
      coverUrl: a.cover_big ?? null,
      coverSource: "deezer",
    }))
    .sort((a, b) => (b.date ?? "").localeCompare(a.date ?? ""));
}

/** Топ треков исполнителя. */
export async function artistTopTracksDeezer(artistId, limit = 50) {
  const data = await dzGet(`/artist/${artistId}/top`, { limit });
  return (data.data || []).map((t) => ({
    mbid: null,
    deezerId: t.id,
    title: t.title,
    artist: t.artist?.name ?? "Unknown",
    durationMs: t.duration ? t.duration * 1000 : null,
    album: t.album?.title ?? null,
    coverUrl: t.album?.cover_big ?? null,
  }));
}

/** Полнотекстовый поиск треков. */
export async function searchTracksDeezer(query, limit = 12) {
  // Запрашиваем с запасом: у Deezer одна песня бывает на нескольких
  // изданиях альбома — схлопываем по паре «название + исполнитель».
  const data = await dzGet("/search", { q: query, limit: limit * 2 });
  const seen = new Set();
  return (data.data || [])
    .map((t) => ({
      mbid: null,
      deezerId: t.id,
      score: null,
      title: t.title,
      artist: t.artist?.name ?? "Unknown",
      durationMs: t.duration ? t.duration * 1000 : null,
      releaseMbid: null,
      album: t.album?.title ?? null,
      date: null,
      coverUrl: t.album?.cover_big ?? null,
      coverSource: "deezer",
      artistPhoto: t.artist?.picture_medium ?? null,
    }))
    .filter((t) => {
      const key = `${t.title} ${t.artist}`.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, limit);
}

/** Треклист альбома Deezer (в порядке пластинки). */
export async function albumTracklistDeezer(albumId) {
  const data = await dzGet(`/album/${albumId}`);
  // У вложенных треков альбома Deezer нет track_position — нумеруем сами.
  const tracks = (data.tracks?.data || []).map((t, i) => ({
    position: i + 1,
    deezerId: t.id,
    title: t.title,
    durationMs: t.duration ? t.duration * 1000 : null,
    mbid: null,
    artist: t.artist?.name ?? null,
  }));
  return {
    title: data.title,
    date: data.release_date ?? null,
    coverUrl: data.cover_big ?? null,
    coverSource: "deezer",
    tracks,
  };
}
