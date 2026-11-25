import { showView } from "../../app/router";
import { artistApi } from "../../entities/artist/api";
import { renderTrackRows } from "../../entities/track/ui/track-rows";
import type { AlbumSummary, ArtistData } from "../../shared/api/types";
import { navBus } from "../../shared/lib/nav";
import { selectTrack } from "../../widgets/player";

/**
 * Страница исполнителя: фото, альбомы (с ленивыми обложками) и все треки.
 * Кэш текущего исполнителя нужен странице альбома для возврата.
 */

const backBtn = document.getElementById("back-btn") as HTMLButtonElement;
const artistPhotoEl = document.getElementById(
  "artist-photo",
) as HTMLImageElement;
const artistNameEl = document.getElementById("artist-name") as HTMLElement;
const artistStatus = document.getElementById("artist-status") as HTMLElement;
const artistAlbumsTitle = document.getElementById(
  "artist-albums-title",
) as HTMLElement;
const artistAlbumsGrid = document.getElementById(
  "artist-albums",
) as HTMLElement;
const artistTracksTitle = document.getElementById(
  "artist-tracks-title",
) as HTMLElement;
const artistTracksGrid = document.getElementById(
  "artist-tracks",
) as HTMLElement;

let currentArtist: ArtistData | null = null;

/** Обложки альбомов MusicBrainz резолвятся лениво, по одной. */
async function loadLazyCover(album: AlbumSummary, card: HTMLElement): Promise<void> {
  try {
    const data = await artistApi.getCover({
      rgid: String(album.mbid),
      artist: currentArtist?.name ?? "",
      album: album.title,
    });
    if (!data.coverUrl) {
      const noCover = card.querySelector(".no-cover");
      if (noCover) noCover.textContent = "Нет обложки";
      return;
    }
    album.coverUrl = data.coverUrl;
    album.coverSource = data.coverSource;
    const wrap = card.querySelector(".cover-wrap");
    if (!wrap) return;
    wrap.querySelector(".no-cover")?.remove();
    const img = document.createElement("img");
    img.src = data.coverUrl;
    img.alt = "Обложка";
    img.loading = "lazy";
    wrap.prepend(img);
    if (data.coverSource) {
      const badge = document.createElement("span");
      badge.className = `badge badge-${data.coverSource}`;
      badge.textContent = data.coverSource === "caa" ? "CAA" : "Deezer";
      wrap.appendChild(badge);
    }
  } catch {
    card.querySelector(".no-cover")?.replaceChildren("Нет обложки");
  }
}

function renderAlbums(container: HTMLElement, albums: AlbumSummary[]): void {
  container.innerHTML = "";
  for (const album of albums) {
    const card = document.createElement("div");
    card.className = "card";
    const cover = album.coverUrl
      ? `<img src="${album.coverUrl}" alt="Обложка" loading="lazy" />`
      : `<div class="no-cover">…</div>`;
    const badge = album.coverSource
      ? `<span class="badge badge-${album.coverSource}">${album.coverSource === "caa" ? "CAA" : "Deezer"}</span>`
      : "";
    card.innerHTML = `
      <div class="cover-wrap">${cover}${badge}</div>
      <div class="card-body">
        <div class="card-title" title="${album.title}">${album.title}</div>
        <div class="card-meta">${album.date ? album.date.slice(0, 4) : ""}</div>
      </div>`;
    card.addEventListener("click", () =>
      navBus.emit("open-album", { album, artist: currentArtist }),
    );
    container.appendChild(card);
    if (!album.coverUrl && album.mbid) {
      void loadLazyCover(album, card);
    }
  }
}

function showArtistView(data: ArtistData): void {
  artistNameEl.textContent = data.name;
  artistPhotoEl.style.visibility = data.photo ? "visible" : "hidden";
  if (data.photo) artistPhotoEl.src = data.photo;
  artistStatus.classList.add("hidden");

  if (data.albums.length > 0) {
    artistAlbumsTitle.classList.remove("hidden");
    renderAlbums(artistAlbumsGrid, data.albums);
  }
  if (data.tracks.length > 0) {
    artistTracksTitle.textContent = `Все треки (${data.tracks.length})`;
    artistTracksTitle.classList.remove("hidden");
    renderTrackRows(
      artistTracksGrid,
      data.tracks,
      (track) =>
        selectTrack(track, {
          queue: data.tracks,
          queueIndex: data.tracks.indexOf(track),
          queueLabel: data.name,
        }),
      { showAlbum: true },
    );
  }
  if (data.albums.length === 0 && data.tracks.length === 0) {
    artistStatus.classList.remove("hidden");
    artistStatus.textContent = "Ничего не найдено";
  }
}

export async function openArtist(name: string): Promise<void> {
  showView("artist-view");

  artistNameEl.textContent = name;
  artistPhotoEl.style.visibility = "hidden";
  artistStatus.classList.remove("hidden");
  artistStatus.textContent = "Загружаю исполнителя…";
  artistAlbumsTitle.classList.add("hidden");
  artistTracksTitle.classList.add("hidden");
  artistAlbumsGrid.innerHTML = "";
  artistTracksGrid.innerHTML = "";

  try {
    const data = await artistApi.getArtist(name);
    currentArtist = data;
    showArtistView(data);
  } catch (err) {
    artistStatus.classList.remove("hidden");
    artistStatus.textContent = `Ошибка загрузки исполнителя: ${err instanceof Error ? err.message : String(err)}`;
  }
}

export function initArtistPage(): void {
  backBtn.addEventListener("click", () => showView("main-view"));
  // Возврат со страницы альбома: данные закэшированы — рендер мгновенный.
  navBus.on("artist:show-cached", (data) => {
    currentArtist = data;
    showView("artist-view");
    showArtistView(data);
  });
}
