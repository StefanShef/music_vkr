import {
  apiDelete,
  apiGet,
  apiPatch,
  apiPost,
} from "../../shared/api/client";
import type { RoomDetails, RoomsList, SongResult } from "../../shared/api/types";

/** API комнат «Угадай мелодию». */
export const roomApi = {
  list: () => apiGet<RoomsList>("/api/rooms"),
  create: (name: string, playlistId: number) =>
    apiPost<{ id: number }>("/api/rooms", { name, playlistId }),
  get: (id: number) => apiGet<RoomDetails>(`/api/rooms/${id}`),
  remove: (id: number) => apiDelete<{ ok: boolean }>(`/api/rooms/${id}`),
  setPublic: (id: number, isPublic: boolean) =>
    apiPatch<{ ok: boolean }>(`/api/rooms/${id}`, { isPublic }),
  clip: (roomId: number, track: { title: string; artist: string }) =>
    apiPost<{ clipUrl: string }>(`/api/rooms/${roomId}/clip`, { track }),
  saveResult: (
    roomId: number,
    result: { guessed: number; missed: number; durationMs: number; details?: SongResult[] },
  ) => apiPost<{ ok: boolean }>(`/api/rooms/${roomId}/result`, result),
};
