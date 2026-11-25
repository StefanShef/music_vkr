import { apiGet } from "../../shared/api/client";
import type { AlbumDetails, AlbumSummary } from "../../shared/api/types";

/** API альбома (по MBID релиза или Deezer ID). */
export const albumApi = {
  getAlbum: (album: AlbumSummary, artistName: string) => {
    const params = new URLSearchParams({ artist: artistName });
    if (album.mbid) params.set("rgid", String(album.mbid));
    else if (album.deezerId) params.set("deezer", String(album.deezerId));
    return apiGet<AlbumDetails>(`/api/album?${params}`);
  },
};
