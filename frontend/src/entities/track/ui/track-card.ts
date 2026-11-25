import { formatDuration } from "../../../shared/lib/format";
import type { Track } from "../../../shared/api/types";
import { attachStreamPrefetch } from "../lib/prefetch-stream";

export interface TrackCardCallbacks {
  onSelect: (track: Track) => void;
  onArtistClick: (artist: string) => void;
}

/** Сетка карточек треков (чарт, поиск, лайки, рекомендации). */
export function renderTrackCards(
  container: HTMLElement,
  tracks: Track[],
  { onSelect, onArtistClick }: TrackCardCallbacks,
): void {
  container.innerHTML = "";
  for (const track of tracks) {
    const card = document.createElement("div");
    card.className = "card";

    const cover = track.coverUrl
      ? `<img src="${track.coverUrl}" alt="Обложка" loading="lazy" />`
      : `<div class="no-cover">Нет обложки</div>`;
    const badge = track.coverSource
      ? `<span class="badge badge-${track.coverSource}">${track.coverSource === "caa" ? "CAA" : "Deezer"}</span>`
      : "";
    const rank = track.rank
      ? `<span class="badge badge-rank">#${track.rank}</span>`
      : "";
    const photo = track.artistPhoto
      ? `<img class="artist-photo" src="${track.artistPhoto}" alt="${track.artist}" />`
      : "";
    const reason = track.reason
      ? `<div class="card-reason">Похоже на «${track.reason.title}» — ${track.reason.artist}</div>`
      : "";

    card.innerHTML = `
      <div class="cover-wrap">${cover}${badge}${rank}</div>
      <div class="card-body">
        <div class="card-title" title="${track.title}">${track.title}</div>
        <div class="card-artist">${photo}<span class="card-artist-name">${track.artist}</span></div>
        <div class="card-meta">
          ${track.album ?? ""}${track.date ? ` · ${track.date.slice(0, 4)}` : ""}
          ${track.durationMs ? ` · ${formatDuration(track.durationMs)}` : ""}
        </div>
        ${reason}
      </div>`;
    card.addEventListener("click", () => onSelect(track));
    // Прогреваем серверный кэш стрима, пока пользователь целится в клик.
    attachStreamPrefetch(card, track);
    // Клик по имени исполнителя — на его страницу, не открывая трек.
    card.querySelector(".card-artist-name")?.addEventListener("click", (e) => {
      e.stopPropagation();
      onArtistClick(track.artist);
    });
    container.appendChild(card);
  }
}
