import { showView } from "../../app/router";
import { playlistApi } from "../../entities/playlist/api";
import type { PlaylistTrackRow } from "../../shared/api/types";
import { formatDuration } from "../../shared/lib/format";
import { selectTrack } from "../../widgets/player";

/**
 * Страница плейлиста: треки с удалением (свой) или readonly-просмотр
 * (публичный плейлист друга — без кнопок удаления и шаринга).
 */

const playlistBackBtn = document.getElementById(
  "playlist-back-btn",
) as HTMLButtonElement;
const playlistTitleEl = document.getElementById(
  "playlist-title",
) as HTMLElement;
const playlistStatus = document.getElementById(
  "playlist-status",
) as HTMLElement;
const playlistTracksEl = document.getElementById(
  "playlist-tracks",
) as HTMLElement;
const playlistShareBtn = document.getElementById(
  "playlist-share-btn",
) as HTMLButtonElement;

/** Строка трека: номер, название, исполнитель, длительность. */
function buildTrackRow(row: PlaylistTrackRow, index: number): HTMLElement {
  const el = document.createElement("div");
  el.className = "track-row";
  el.innerHTML = `
    <span class="track-num">${index + 1}</span>
    <span class="track-name" title="${row.track.title}">${row.track.title}</span>
    <span class="track-album" title="${row.track.artist}">${row.track.artist}</span>
    <span class="track-dur">${formatDuration(row.track.durationMs)}</span>`;
  el.addEventListener("click", () => selectTrack(row.track));
  return el;
}

export async function openPlaylist(id: number): Promise<void> {
  showView("playlist-view");
  playlistTitleEl.textContent = "…";
  playlistStatus.classList.remove("hidden");
  playlistStatus.textContent = "Загружаю…";
  playlistTracksEl.innerHTML = "";
  try {
    const pl = await playlistApi.get(id);
    playlistTitleEl.textContent = pl.name;
    playlistStatus.classList.add("hidden");
    playlistShareBtn.classList.remove("hidden");
    playlistShareBtn.textContent = pl.isPublic ? "Публичный ✓" : "Поделиться";
    playlistShareBtn.onclick = async () => {
      if (pl.isPublic) return;
      await playlistApi.setPublic(pl.id, true).catch(() => {});
      playlistShareBtn.textContent = "Публичный ✓";
    };
    if (pl.tracks.length === 0) {
      playlistStatus.classList.remove("hidden");
      playlistStatus.textContent = "В плейлисте пока нет треков";
      return;
    }
    pl.tracks.forEach((row, i) => {
      const el = buildTrackRow(row, i);
      const del = document.createElement("button");
      del.className = "track-del";
      del.textContent = "✕";
      del.title = "Убрать из плейлиста";
      del.addEventListener("click", async (e) => {
        e.stopPropagation();
        await playlistApi.removeTrack(pl.id, row.trackId).catch(() => {});
        el.remove();
      });
      el.appendChild(del);
      playlistTracksEl.appendChild(el);
    });
  } catch (err) {
    playlistStatus.textContent = `Ошибка: ${err instanceof Error ? err.message : String(err)}`;
  }
}

/** Readonly-просмотр чужого публичного плейлиста. */
export async function openSharedPlaylist(
  id: number,
  name: string,
): Promise<void> {
  showView("playlist-view");
  playlistTitleEl.textContent = name;
  playlistStatus.classList.remove("hidden");
  playlistStatus.textContent = "Загружаю…";
  playlistTracksEl.innerHTML = "";
  playlistShareBtn.classList.add("hidden");
  try {
    const pl = await playlistApi.get(id);
    playlistStatus.classList.add("hidden");
    if (pl.tracks.length === 0) {
      playlistStatus.classList.remove("hidden");
      playlistStatus.textContent = "В плейлисте пока нет треков";
      return;
    }
    pl.tracks.forEach((row, i) => {
      playlistTracksEl.appendChild(buildTrackRow(row, i));
    });
  } catch (err) {
    playlistTracksEl.innerHTML = `<div class="status">Ошибка: ${err instanceof Error ? err.message : String(err)}</div>`;
  }
}

export function initPlaylistPage(): void {
  playlistBackBtn.addEventListener("click", () => showView("playlists-view"));
}
