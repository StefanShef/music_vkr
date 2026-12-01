//frontend\src\pages\album\index.ts
import { showView } from "../../app/router";
import { albumApi } from "../../entities/album/api";
import { renderTrackRows } from "../../entities/track/ui/track-rows";
import type { AlbumSummary, ArtistData, Track } from "../../shared/api/types";
import { navBus } from "../../shared/lib/nav";
import { selectTrack } from "../../widgets/player";

/**
 * Страница альбома: hero-баннер с обложкой на весь экран (размытый фон,
 * бейдж «Альбом», кнопки «Слушать» / «Перемешать») и трек-лист.
 */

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

const ICON_PLAY = `<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5.14v14l11-7-11-7z"/></svg>`;
const ICON_SHUFFLE = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 18h1.4c1.3 0 2.5-.6 3.3-1.7l6.1-8.6c.7-1.1 2-1.7 3.3-1.7H22"/><path d="m18 2 4 4-4 4"/><path d="M2 6h1.9c1.5 0 2.9.9 3.6 2.2"/><path d="M22 18h-5.9c-1.3 0-2.6-.7-3.3-1.8l-.5-.8"/><path d="m18 14 4 4-4 4"/></svg>`;
const ICON_ALBUM = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="18" height="18" x="3" y="3" rx="3"/><path d="M3 9h18"/><circle cx="8.5" cy="14" r="1.5"/><circle cx="15.5" cy="14" r="1.5"/></svg>`;

// Исполнитель, со страницы которого открыли альбом (для кнопки «Назад»).
let currentArtist: ArtistData | null = null;
// Текущий трек-лист — нужен кнопкам «Слушать» и «Перемешать».
let currentTracks: Track[] = [];
let currentAlbumTitle = "";

let heroReady = false;
let albumHeaderEl: HTMLElement | null = null;
let albumHeroBg: HTMLElement | null = null;
let albumHeroActions: HTMLElement | null = null;
let albumPlayBtn: HTMLButtonElement | null = null;
let albumShuffleBtn: HTMLButtonElement | null = null;

function pluralize(count: number, forms: [string, string, string]): string {
  const n = Math.abs(count) % 100;
  const n1 = n % 10;
  if (n > 10 && n < 20) return `${count} ${forms[2]}`;
  if (n1 > 1 && n1 < 5) return `${count} ${forms[1]}`;
  if (n1 === 1) return `${count} ${forms[0]}`;
  return `${count} ${forms[2]}`;
}

/** Превращает стандартную шапку .album-header в hero-баннер. */
function ensureAlbumHero(): void {
  if (heroReady) return;
  heroReady = true;

  albumHeaderEl = albumTitleEl.closest(".album-header") as HTMLElement | null;
  if (!albumHeaderEl) return;

  albumHeroBg = document.createElement("div");
  albumHeroBg.className = "album-hero-bg";
  albumHeaderEl.insertBefore(albumHeroBg, albumCoverEl);

  const coverWrap = document.createElement("div");
  coverWrap.className = "album-cover-wrap";

  const coverFallback = document.createElement("div");
  coverFallback.className = "album-cover-fallback";
  coverFallback.innerHTML = ICON_ALBUM;

  albumHeaderEl.insertBefore(coverWrap, albumCoverEl);
  coverWrap.append(coverFallback, albumCoverEl);

  const info = document.createElement("div");
  info.className = "album-hero-info";

  const badge = document.createElement("span");
  badge.className = "album-hero-badge";
  badge.innerHTML = `${ICON_ALBUM}<span>Альбом</span>`;

  albumMetaEl.classList.remove("card-meta");
  albumMetaEl.classList.add("album-hero-meta");

  albumHeroActions = document.createElement("div");
  albumHeroActions.className = "album-hero-actions hidden";

  albumPlayBtn = document.createElement("button");
  albumPlayBtn.type = "button";
  albumPlayBtn.className = "auth-btn btn-with-icon album-play-all-btn";
  albumPlayBtn.innerHTML = `${ICON_PLAY}<span>Слушать</span>`;

  albumShuffleBtn = document.createElement("button");
  albumShuffleBtn.type = "button";
  albumShuffleBtn.className = "share-btn btn-with-icon album-shuffle-btn";
  albumShuffleBtn.innerHTML = `${ICON_SHUFFLE}<span>Перемешать</span>`;

  albumHeroActions.append(albumPlayBtn, albumShuffleBtn);
  info.append(badge, albumTitleEl, albumMetaEl, albumHeroActions);
  albumHeaderEl.appendChild(info);

  // Пустой анонимный div, в котором раньше лежали заголовок и мета.
  albumHeaderEl.querySelector(":scope > div:empty")?.remove();

  albumPlayBtn.addEventListener("click", () => {
    if (currentTracks.length === 0) return;
    selectTrack(currentTracks[0], {
      queue: currentTracks,
      queueIndex: 0,
      queueLabel: currentAlbumTitle,
    });
  });

  albumShuffleBtn.addEventListener("click", () => {
    if (currentTracks.length === 0) return;
    const idx = Math.floor(Math.random() * currentTracks.length);
    selectTrack(currentTracks[idx], {
      queue: currentTracks,
      queueIndex: idx,
      queueLabel: currentAlbumTitle,
    });
  });
}

/** Задаёт (или убирает) размытый фон hero-баннера из обложки альбома. */
function setAlbumHeroCover(coverUrl: string | null | undefined): void {
  if (!albumHeaderEl || !albumHeroBg) return;
  if (coverUrl) {
    albumHeroBg.style.backgroundImage = `url("${coverUrl.replace(/"/g, '\\"')}")`;
    albumHeaderEl.classList.add("has-cover");
  } else {
    albumHeroBg.style.backgroundImage = "";
    albumHeaderEl.classList.remove("has-cover");
  }
}

function updateAlbumActions(): void {
  albumHeroActions?.classList.toggle("hidden", currentTracks.length === 0);
}

export async function openAlbum(
  album: AlbumSummary,
  artist: ArtistData | null,
): Promise<void> {
  ensureAlbumHero();
  currentArtist = artist;
  showView("album-view");

  albumTitleEl.textContent = album.title;
  currentAlbumTitle = album.title;
  currentTracks = [];
  updateAlbumActions();

  const metaParts = [currentArtist?.name, album.date?.slice(0, 4)].filter(
    Boolean,
  );
  albumMetaEl.textContent = metaParts.join(" · ");

  albumCoverEl.style.visibility = album.coverUrl ? "visible" : "hidden";
  setAlbumHeroCover(album.coverUrl);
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
      setAlbumHeroCover(data.coverUrl);
    }
    albumTitleEl.textContent = data.title;
    currentAlbumTitle = data.title;
    // Трекам подставляем обложку альбома и имя исполнителя — для панели плеера.
    const tracks: Track[] = data.tracks.map((t) => ({
      ...t,
      artist: t.artist ?? data.artist ?? currentArtist?.name ?? "",
      coverUrl: data.coverUrl,
    }));
    currentTracks = tracks;
    updateAlbumActions();

    const meta = [
      data.artist ?? currentArtist?.name,
      album.date?.slice(0, 4),
      tracks.length > 0 ? pluralize(tracks.length, ["трек", "трека", "треков"]) : "",
    ].filter(Boolean);
    albumMetaEl.textContent = meta.join(" · ");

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
  ensureAlbumHero();
  albumBackBtn.addEventListener("click", () => {
    // Данные исполнителя закэшированы — возврат мгновенный.
    if (currentArtist) navBus.emit("artist:show-cached", currentArtist);
    else showView("main-view");
  });
}