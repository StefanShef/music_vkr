//frontend\src\pages\likes\index.ts
import { showView } from "../../app/router";
import { renderTrackCards } from "../../entities/track/ui/track-card";
import { userApi } from "../../entities/user/api";
import { requireAuth } from "../../features/auth/model";
import type { Track } from "../../shared/api/types";
import { navBus } from "../../shared/lib/nav";
import { selectTrack } from "../../widgets/player";

/**
 * Страница «Мне нравится»: hero-баннер в стиле Spotify «Liked Songs» /
 * VK Музыка (большое сердце, счётчик треков и длительности, кнопки
 * «Слушать» и «Перемешать») + сетка лайкнутых треков.
 */

const likesView = document.getElementById("likes-view") as HTMLElement;
const likesBackBtn = document.getElementById(
  "likes-back-btn",
) as HTMLButtonElement;
const likesStatus = document.getElementById("likes-status") as HTMLElement;
const likesGrid = document.getElementById("likes-grid") as HTMLElement;

const ICON_PLAY = `<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5.14v14l11-7-11-7z"/></svg>`;
const ICON_SHUFFLE = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 18h1.4c1.3 0 2.5-.6 3.3-1.7l6.1-8.6c.7-1.1 2-1.7 3.3-1.7H22"/><path d="m18 2 4 4-4 4"/><path d="M2 6h1.9c1.5 0 2.9.9 3.6 2.2"/><path d="M22 18h-5.9c-1.3 0-2.6-.7-3.3-1.8l-.5-.8"/><path d="m18 14 4 4-4 4"/></svg>`;
const ICON_HEART = `<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/></svg>`;

let currentTracks: Track[] = [];
let heroReady = false;
let likesHeroMeta: HTMLElement | null = null;
let likesHeroActions: HTMLElement | null = null;

function pluralize(count: number, forms: [string, string, string]): string {
  const n = Math.abs(count) % 100;
  const n1 = n % 10;
  if (n > 10 && n < 20) return `${count} ${forms[2]}`;
  if (n1 > 1 && n1 < 5) return `${count} ${forms[1]}`;
  if (n1 === 1) return `${count} ${forms[0]}`;
  return `${count} ${forms[2]}`;
}

/** Суммарная длительность списка: «1 ч 24 мин» / «36 мин». */
function formatTotalDuration(tracks: Track[]): string {
  const totalMin = Math.round(
    tracks.reduce((sum, t) => sum + (t.durationMs ?? 0), 0) / 60000,
  );
  if (totalMin <= 0) return "";
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return h > 0 ? `${h} ч ${m} мин` : `${m} мин`;
}

/**
 * Hero-баннер страницы: собирается из существующего заголовка h2,
 * чтобы HTML не менять.
 */
function ensureLikesHero(): void {
  if (heroReady) return;
  heroReady = true;

  const title = likesView.querySelector<HTMLElement>("h2.section-title");
  if (!title) return;

  const hero = document.createElement("div");
  hero.className = "likes-hero";

  const emblem = document.createElement("div");
  emblem.className = "likes-hero-emblem";
  emblem.innerHTML = ICON_HEART;

  const info = document.createElement("div");
  info.className = "likes-hero-info";

  title.classList.add("likes-hero-title");

  likesHeroMeta = document.createElement("div");
  likesHeroMeta.className = "likes-hero-meta";

  likesHeroActions = document.createElement("div");
  likesHeroActions.className = "likes-hero-actions hidden";

  const playBtn = document.createElement("button");
  playBtn.type = "button";
  playBtn.className = "auth-btn btn-with-icon likes-play-btn";
  playBtn.innerHTML = `${ICON_PLAY}<span>Слушать</span>`;
  playBtn.addEventListener("click", () => {
    if (currentTracks.length === 0) return;
    selectTrack(currentTracks[0], {
      queue: currentTracks,
      queueIndex: 0,
      queueLabel: "Мне нравится",
    });
  });

  const shuffleBtn = document.createElement("button");
  shuffleBtn.type = "button";
  shuffleBtn.className = "share-btn btn-with-icon likes-shuffle-btn";
  shuffleBtn.innerHTML = `${ICON_SHUFFLE}<span>Перемешать</span>`;
  shuffleBtn.addEventListener("click", () => {
    if (currentTracks.length === 0) return;
    const idx = Math.floor(Math.random() * currentTracks.length);
    selectTrack(currentTracks[idx], {
      queue: currentTracks,
      queueIndex: idx,
      queueLabel: "Мне нравится",
    });
  });

  likesHeroActions.append(playBtn, shuffleBtn);
  info.append(title, likesHeroMeta, likesHeroActions);
  hero.append(emblem, info);
  likesView.insertBefore(hero, likesView.querySelector("#likes-status"));
}

function updateLikesHero(tracks: Track[]): void {
  currentTracks = tracks;
  if (!likesHeroMeta || !likesHeroActions) return;
  if (tracks.length === 0) {
    likesHeroMeta.textContent = "";
    likesHeroActions.classList.add("hidden");
    return;
  }
  const parts = [
    pluralize(tracks.length, ["трек", "трека", "треков"]),
    formatTotalDuration(tracks),
  ].filter(Boolean);
  likesHeroMeta.textContent = parts.join(" · ");
  likesHeroActions.classList.remove("hidden");
}

export async function openLikes(): Promise<void> {
  if (!requireAuth()) return;
  ensureLikesHero();
  showView("likes-view");
  likesGrid.innerHTML = "";
  likesStatus.classList.remove("hidden");
  likesStatus.textContent = "Загружаю…";
  try {
    const rows = await userApi.getLikes();
    likesStatus.classList.add("hidden");
    if (rows.length === 0) {
      updateLikesHero([]);
      likesStatus.classList.remove("hidden");
      likesStatus.textContent = "Пока пусто — лайкайте треки ♡";
    } else {
      const tracks = rows.map((row) => row.track);
      updateLikesHero(tracks);
      renderTrackCards(likesGrid, tracks, {
        // Лайки — тоже список: навигация ‹ › идёт по нему.
        onSelect: (track: Track) =>
          selectTrack(track, {
            queue: tracks,
            queueIndex: tracks.indexOf(track),
            queueLabel: "Мне нравится",
          }),
        onArtistClick: (name: string) => navBus.emit("open-artist", { name }),
      });
    }
  } catch (err) {
    likesStatus.textContent = `Ошибка загрузки: ${err instanceof Error ? err.message : String(err)}`;
  }
}

export function initLikesPage(): void {
  ensureLikesHero();
  likesBackBtn.addEventListener("click", () => showView("main-view"));
}