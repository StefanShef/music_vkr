import { formatDuration } from "../../../shared/lib/format";
import type { Track } from "../../../shared/api/types";
import { attachStreamPrefetch } from "../lib/prefetch-stream";

/** Листинг треков строками: позиция/номер, название, альбом, длительность. */
export function renderTrackRows(
  container: HTMLElement,
  tracks: Track[],
  onSelect: (track: Track) => void,
  { showAlbum = false }: { showAlbum?: boolean } = {},
): void {
  container.innerHTML = "";
  tracks.forEach((track, i) => {
    const row = document.createElement("div");
    row.className = "track-row";
    row.innerHTML = `
      <span class="track-num">${track.position ?? i + 1}</span>
      <span class="track-name" title="${track.title}">${track.title}</span>
      ${showAlbum ? `<span class="track-album" title="${track.album ?? ""}">${track.album ?? ""}</span>` : ""}
      <span class="track-dur">${formatDuration(track.durationMs)}</span>`;
    row.addEventListener("click", () => onSelect(track));
    attachStreamPrefetch(row, track);
    container.appendChild(row);
  });
}
