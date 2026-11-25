import {
  apiDelete,
  apiGet,
  apiPatch,
  apiPost,
} from "../../shared/api/client";
import type {
  PlaylistDetails,
  PlaylistSummary,
  Track,
} from "../../shared/api/types";

/** API плейлистов. */
export const playlistApi = {
  list: () => apiGet<PlaylistSummary[]>("/api/playlists"),
  create: (name: string) =>
    apiPost<PlaylistSummary>("/api/playlists", { name }),
  remove: (id: number) => apiDelete<{ ok: boolean }>(`/api/playlists/${id}`),
  get: (id: number) => apiGet<PlaylistDetails>(`/api/playlists/${id}`),
  setPublic: (id: number, isPublic: boolean) =>
    apiPatch<{ ok: boolean }>(`/api/playlists/${id}`, { isPublic }),
  addTrack: (id: number, track: Track) =>
    apiPost<{ ok: boolean }>(`/api/playlists/${id}/tracks`, { track }),
  removeTrack: (id: number, trackId: string) =>
    apiDelete<{ ok: boolean }>(
      `/api/playlists/${id}/tracks/${encodeURIComponent(trackId)}`,
    ),
};
