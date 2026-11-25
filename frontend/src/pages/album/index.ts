import { showView } from "../../app/router";
import { albumApi } from "../../entities/album/api";
import { renderTrackRows } from "../../entities/track/ui/track-rows";
import type { AlbumSummary, ArtistData, Track } from "../../shared/api/types";
import { navBus } from "../../shared/lib/nav";
import { selectTrack } from "../../widgets/player";

/** Страница альбома: обложка, мета и трек-лист. */

const albumBackBtn = document.getElementById(
  "album-back-btn",
) as HTMLButtonElement;
const albumCoverEl = document.getElementById(
  "album-cover",
) as HTMLImageElement;
const albumTitleEl = document.getElementById("album-title") as HTMLElement;
const albumMetaEl = document.getElementById("album-meta") as HTMLElement;
const albumStatus = document.getElementById("album-status") as HTMLElement;
const albumTracksEl = document.getElementById("album-tracks") as HTMLElement;

// Исполнитель, со страницы которого открыли альбом (для кнопки «Назад»).
let currentArtist: ArtistData | null = null;

export async function openAlbum(
  album: AlbumSummary,
  artist: ArtistData | null,
): Promise<void> {
  currentArtist = artist;
  showView("album-view");

  albumTitleEl.textContent = album.title;
  albumMetaEl.textContent = [currentArtist?.name, album.date?.slice(0, 4)]
    .filter(Boolean)
    .join(" · ");
  albumCoverEl.style.visibility = album.coverUrl ? "visible" : "hidden";
  if (album.coverUrl) albumCoverEl.src = album.coverUrl;
  albumStatus.classList.remove("hidden");
  albumStatus.textContent = "Загружаю альбом…";
  albumTracksEl.innerHTML = "";

  try {
    const data = await albumApi.getAlbum(album, currentArtist?.name ?? "");

    albumStatus.classList.add("hidden");
    if (data.coverUrl) {
      albumCoverEl.src = data.coverUrl;
      albumCoverEl.style.visibility = "visible";
    }
    albumTitleEl.textContent = data.title;
    // Трекам подставляем обложку альбома и имя исполнителя — для панели плеера.
    const tracks: Track[] = data.tracks.map((t) => ({
      ...t,
      artist: t.artist ?? data.artist ?? currentArtist?.name ?? "",
      coverUrl: data.coverUrl,
    }));
    renderTrackRows(albumTracksEl, tracks, (track) =>
      selectTrack(track, {
        queue: tracks,
        queueIndex: tracks.indexOf(track),
        queueLabel: data.title,
      }),
    );
  } catch (err) {
    albumStatus.classList.remove("hidden");
    albumStatus.textContent = `Ошибка загрузки альбома: ${err instanceof Error ? err.message : String(err)}`;
  }
}

export function initAlbumPage(): void {
  albumBackBtn.addEventListener("click", () => {
    // Данные исполнителя закэшированы — возврат мгновенный.
    if (currentArtist) navBus.emit("artist:show-cached", currentArtist);
    else showView("main-view");
  });
}
