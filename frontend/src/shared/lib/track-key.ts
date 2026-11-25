import type { Track } from "../api/types";

/** Стабильный идентификатор трека: Deezer ID, иначе ключ «title|artist».
 *  Должен совпадать с trackId() в server.mjs. */
export function trackKey(track: Track): string {
  return track.deezerId != null
    ? String(track.deezerId)
    : `${track.title}|${track.artist}`;
}
