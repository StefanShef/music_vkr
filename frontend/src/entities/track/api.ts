import { apiDelete, apiGet, apiPost } from "../../shared/api/client";
import type {
  LyricsResult,
  SuggestItem,
  Track,
} from "../../shared/api/types";

/** API треков: чарт, поиск, текст, стриминг, скачивание, учёт прослушивания. */

export const trackApi = {
  getChart: () => apiGet<Track[]>("/api/chart"),
  getTracks: () => apiGet<Track[]>("/api/tracks"),
  search: (q: string) =>
    apiGet<Track[]>(`/api/search?q=${encodeURIComponent(q)}`),
  suggest: (q: string) =>
    apiGet<SuggestItem[]>(`/api/search/suggest?q=${encodeURIComponent(q)}`),

  getLyrics: (track: Track) => {
    const params = new URLSearchParams({
      artist: track.artist,
      track: track.title,
    });
    if (track.durationMs) params.set("duration", String(track.durationMs));
    return apiGet<LyricsResult>(`/api/lyrics?${params}`);
  },

  /** URL потокового воспроизведения (файл не скачивается). */
  streamUrl: (track: Track) => {
    const params = new URLSearchParams({
      title: track.title,
      artist: track.artist ?? "",
    });
    return `/api/stream?${params}`;
  },

  /** Прогрев серверного кэша стрима (вызывается при наведении на карточку). */
  prefetchStream: (track: Track) => {
    const params = new URLSearchParams({
      title: track.title,
      artist: track.artist ?? "",
    });
    return apiGet<{ ok: boolean; videoId: string }>(
      `/api/stream/resolve?${params}`,
    );
  },

  download: (track: Track) =>
    apiPost<{ ok: boolean }>("/api/download", {
      title: track.title,
      artist: track.artist,
      track,
    }),

  /** TrackId'ы скачанных треков (плейлист «Скачанное»). */
  getDownloads: () => apiGet<{ trackIds: string[] }>("/api/downloads"),

  postListen: (track: Track, seconds: number) =>
    apiPost<{ ok: boolean }>("/api/listen", { track, seconds }),

  like: (track: Track) => apiPost<{ ok: boolean }>("/api/likes", { track }),
  unlike: (trackId: string) =>
    apiDelete<{ ok: boolean }>(`/api/likes/${encodeURIComponent(trackId)}`),
};
