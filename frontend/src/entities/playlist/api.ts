import {
  apiDelete,
  apiGet,
  apiPatch,
  apiPost,
} from "../../shared/api/client";
import type {
  PlaylistDetails,
  PlaylistMember,
  PlaylistSummary,
  Track,
} from "../../shared/api/types";

/** API плейлистов (включая совместные). */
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

  // --- Участники совместного плейлиста (только владелец) ---
  listMembers: (id: number) =>
    apiGet<PlaylistMember[]>(`/api/playlists/${id}/members`),
  addMember: (id: number, userId: number, rights: MemberRights) =>
    apiPost<{ ok: boolean }>(`/api/playlists/${id}/members`, {
      userId,
      ...rights,
    }),
  updateMember: (id: number, userId: number, rights: MemberRights) =>
    apiPatch<{ ok: boolean }>(`/api/playlists/${id}/members/${userId}`, rights),
  removeMember: (id: number, userId: number) =>
    apiDelete<{ ok: boolean }>(`/api/playlists/${id}/members/${userId}`),
};

export interface MemberRights {
  canAdd: boolean;
  canRemove: boolean;
}
