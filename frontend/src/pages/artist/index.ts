import { showView } from "../../app/router";
import { artistApi } from "../../entities/artist/api";
import { renderTrackRows } from "../../entities/track/ui/track-rows";
import type { AlbumSummary, ArtistData } from "../../shared/api/types";
import { navBus } from "../../shared/lib/nav";
import { selectTrack } from "../../widgets/player";

/**
 * Страница исполнителя: баннер с крупным фото, альбомы (с ленивыми обложками)
 * и все треки. Кэш текущего исполнителя нужен странице альбома для возврата.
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

const ICON_PLAY = `<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5.14v14l11-7-11-7z"/></svg>`;
const ICON_SHUFFLE = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 18h1.4c1.3 0 2.5-.6 3.3-1.7l6.1-8.6c.7-1.1 2-1.7 3.3-1.7H22"/><path d="m18 2 4 4-4 4"/><path d="M2 6h1.9c1.5 0 2.9.9 3.6 2.2"/><path d="M22 18h-5.9c-1.3 0-2.6-.7-3.3-1.8l-.5-.8"/><path d="m18 14 4 4-4 4"/></svg>`;
const ICON_ARTIST = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>`;

let currentArtist: ArtistData | null = null;
let heroReady = false;
let artistHeaderEl: HTMLElement | null = null;
let artistHeroBg: HTMLElement | null = null;
let artistHeroMeta: HTMLElement | null = null;
let artistHeroActions: HTMLElement | null = null;
let artistPlayBtn: HTMLButtonElement | null = null;
let artistShuffleBtn: HTMLButtonElement | null = null;

function pluralize(count: number, forms: [string, string, string]): string {
  const n = Math.abs(count) % 100;
  const n1 = n % 10;
  if (n > 10 && n < 20) return `${count} ${forms[2]}`;
  if (n1 > 1 && n1 < 5) return `${count} ${forms[1]}`;
  if (n1 === 1) return `${count} ${forms[0]}`;
  return `${count} ${forms[2]}`;
}

/** Превращает стандартную шапку .artist-header в современный hero-баннер. */
function ensureArtistHero(): void {
  if (heroReady) return;
  heroReady = true;

  artistHeaderEl = artistNameEl.closest(".artist-header") as HTMLElement | null;
  if (!artistHeaderEl) return;

  artistHeroBg = document.createElement("div");
  artistHeroBg.className = "artist-hero-bg";

  const photoWrap = document.createElement("div");
  photoWrap.className = "artist-photo-wrap";

  const photoFallback = document.createElement("div");
  photoFallback.className = "artist-photo-fallback";
  photoFallback.innerHTML = ICON_ARTIST;

  artistHeaderEl.insertBefore(artistHeroBg, artistPhotoEl);
  artistHeaderEl.insertBefore(photoWrap, artistPhotoEl);
  photoWrap.append(photoFallback, artistPhotoEl);

  const info = document.createElement("div");
  info.className = "artist-hero-info";

  const badge = document.createElement("span");
  badge.className = "artist-hero-badge";
  badge.innerHTML = `${ICON_ARTIST}<span>Исполнитель</span>`;

  artistHeroMeta = document.createElement("div");
  artistHeroMeta.className = "artist-hero-meta";

  artistHeroActions = document.createElement("div");
  artistHeroActions.className = "artist-hero-actions hidden";

  artistPlayBtn = document.createElement("button");
  artistPlayBtn.type = "button";
  artistPlayBtn.className = "auth-btn btn-with-icon artist-play-all-btn";
  artistPlayBtn.innerHTML = `${ICON_PLAY}<span>Слушать</span>`;

  artistShuffleBtn = document.createElement("button");
  artistShuffleBtn.type = "button";
  artistShuffleBtn.className = "share-btn btn-with-icon artist-shuffle-btn";
  artistShuffleBtn.innerHTML = `${ICON_SHUFFLE}<span>Перемешать</span>`;

  artistHeroActions.append(artistPlayBtn, artistShuffleBtn);
  artistHeaderEl.appendChild(info);
  info.append(badge, artistNameEl, artistHeroMeta, artistHeroActions);
}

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
    const noCover = card.querySelector(".no-cover");
    if (noCover) noCover.textContent = "Нет обложки";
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
    card.innerHTML = `<div class="cover-wrap">${cover}${badge}</div>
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
  ensureArtistHero();
  artistNameEl.textContent = data.name;

  if (data.photo) {
    artistPhotoEl.src = data.photo;
    artistPhotoEl.style.visibility = "visible";
    artistHeaderEl?.classList.add("has-photo");
    if (artistHeroBg) {
      artistHeroBg.style.backgroundImage = `url("${data.photo.replace(/"/g, '\\"')}")`;
    }
  } else {
    artistPhotoEl.removeAttribute("src");
    artistPhotoEl.style.visibility = "hidden";
    artistHeaderEl?.classList.remove("has-photo");
    if (artistHeroBg) artistHeroBg.style.backgroundImage = "";
  }

  if (artistHeroMeta) {
    const parts: string[] = [];
    if (data.albums.length > 0) {
      parts.push(pluralize(data.albums.length, ["альбом", "альбома", "альбомов"]));
    }
    if (data.tracks.length > 0) {
      parts.push(pluralize(data.tracks.length, ["трек", "трека", "треков"]));
    }
    artistHeroMeta.textContent = parts.join(" · ");
  }

  if (artistHeroActions && artistPlayBtn && artistShuffleBtn) {
    if (data.tracks.length > 0) {
      artistHeroActions.classList.remove("hidden");
      artistPlayBtn.onclick = () =>
        selectTrack(data.tracks[0], {
          queue: data.tracks,
          queueIndex: 0,
          queueLabel: data.name,
        });
      artistShuffleBtn.onclick = () => {
        const idx = Math.floor(Math.random() * data.tracks.length);
        selectTrack(data.tracks[idx], {
          queue: data.tracks,
          queueIndex: idx,
          queueLabel: data.name,
        });
      };
    } else {
      artistHeroActions.classList.add("hidden");
    }
  }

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
  ensureArtistHero();
  showView("artist-view");
  artistNameEl.textContent = name;
  artistPhotoEl.style.visibility = "hidden";
  artistHeaderEl?.classList.remove("has-photo");
  if (artistHeroBg) artistHeroBg.style.backgroundImage = "";
  if (artistHeroMeta) artistHeroMeta.textContent = "";
  artistHeroActions?.classList.add("hidden");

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
  ensureArtistHero();
  backBtn.addEventListener("click", () => showView("main-view"));
  // Возврат со страницы альбома: данные закэшированы — рендер мгновенный.
  navBus.on("artist:show-cached", (data) => {
    currentArtist = data;
    showView("artist-view");
    showArtistView(data);
  });
}