import { apiGet } from "../../shared/api/client";
import type { ArtistData, CoverResult } from "../../shared/api/types";

/** API исполнителей и ленивых обложек альбомов. */
export const artistApi = {
  getArtist: (name: string) =>
    apiGet<ArtistData>(`/api/artist?name=${encodeURIComponent(name)}`),

  getCover: (params: { rgid: string; artist: string; album: string }) =>
    apiGet<CoverResult>(`/api/cover?${new URLSearchParams(params)}`),
};
