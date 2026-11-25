import { getCurrentUser } from "../../entities/session/model";
import { trackApi } from "../../entities/track/api";
import { isLiked, toggleLike } from "../../features/like-track/model";
import {
  flushListen,
  resetTracker,
  shouldFlush,
  tickTimeupdate,
} from "../../features/listen-tracker/model";
import {
  activeLineIndex,
  adjustManualOffset,
  computeAutoOffset,
  resetSync,
  setRefDuration,
  totalOffset,
} from "../../features/lyrics-sync/model";
import { initPlaylistMenu } from "../../features/add-to-playlist/model";
import { initDownloadButton } from "../../features/download-track/model";
import {
  isWaveActive,
  sendWaveEvent,
  setWaveActive,
} from "../../features/wave-session/model";
import { parseLrc } from "../../shared/lib/lrc";
import type { LyricLine } from "../../shared/lib/lrc";
import { Bus } from "../../shared/lib/bus";
import { navBus } from "../../shared/lib/nav";
import type { Track } from "../../shared/api/types";

/**
 * Нижняя панель: плеер + текст выбранного трека.
 * selectTrack() — единая точка выбора трека из любого места приложения.
 */

/** События плеера для внешних подписчиков (страница «Волна»). */
export const playerEvents = new Bus<{ ended: void }>();

const panel = document.getElementById("panel") as HTMLElement;
const panelCover = document.getElementById("panel-cover") as HTMLImageElement;
const panelTitle = document.getElementById("panel-title") as HTMLElement;
const panelArtist = document.getElementById("panel-artist") as HTMLElement;
const panelState = document.getElementById("panel-state") as HTMLElement;
const lyricsEl = document.getElementById("lyrics") as HTMLElement;
const playBtn = document.getElementById("play-btn") as HTMLButtonElement;
const likeBtn = document.getElementById("like-btn") as HTMLButtonElement;
const downloadBtn = document.getElementById("download-btn") as HTMLButtonElement;
const addToPlaylistBtn = document.getElementById(
  "add-to-playlist-btn",
) as HTMLButtonElement;
const playlistMenuEl = document.getElementById("playlist-menu") as HTMLElement;
const syncMinusBtn = document.getElementById("sync-minus") as HTMLButtonElement;
const syncPlusBtn = document.getElementById("sync-plus") as HTMLButtonElement;
const syncValueEl = document.getElementById("sync-value") as HTMLElement;
const audio = document.getElementById("audio") as HTMLAudioElement;

let currentTrack: Track | null = null;
let syncedLines: LyricLine[] = [];
let lastTimeupdate: number | null = null;

export function getCurrentTrack(): Track | null {
  return currentTrack;
}

export function pauseMainAudio(): void {
  audio.pause();
}

function updateLikeBtn(): void {
  const liked = currentTrack != null && isLiked(currentTrack);
  likeBtn.classList.toggle("liked", liked);
  likeBtn.textContent = liked ? "♥" : "♡";
}

/** Обновить сердечко снаружи (после загрузки likedIds). */
export function refreshLikeBtn(): void {
  updateLikeBtn();
}

function updateSyncLabel(): void {
  syncValueEl.textContent = `${totalOffset().toFixed(1)}с`;
}

function updateHighlight(): void {
  if (syncedLines.length === 0) return;
  const active = activeLineIndex(syncedLines, audio.currentTime);
  lyricsEl
    .querySelectorAll("p.active")
    .forEach((p) => p.classList.remove("active"));
  if (active >= 0) {
    const el = lyricsEl.querySelector(`p[data-line="${active}"]`);
    el?.classList.add("active");
    el?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }
}

async function loadLyrics(track: Track): Promise<void> {
  try {
    const data = await trackApi.getLyrics(track);
    setRefDuration(data.refDuration ?? null);

    if (data.synced) {
      syncedLines = parseLrc(data.synced);
      lyricsEl.innerHTML = syncedLines
        .map((l, i) => `<p data-line="${i}">${l.text}</p>`)
        .join("");
      panelState.textContent = "Текст синхронизирован · подключаю поток…";
    } else if (data.plain) {
      lyricsEl.innerHTML = data.plain
        .split("\n")
        .map((l) => `<p>${l || "&nbsp;"}</p>`)
        .join("");
      panelState.textContent = "Текст без синхронизации · подключаю поток…";
    } else {
      lyricsEl.innerHTML = `<p class="muted">${data.instrumental ? "Инструментал" : "Текст не найден"}</p>`;
      panelState.textContent = "Подключаю поток…";
    }
  } catch {
    lyricsEl.innerHTML = `<p class="muted">Не удалось загрузить текст</p>`;
  }
}

async function downloadAndPlay(track: Track): Promise<void> {
  try {
    // Потоковое воспроизведение: файл не скачивается, браузер играет
    // MP3-поток по мере поступления (см. /api/stream).
    audio.src = trackApi.streamUrl(track);
    playBtn.disabled = false;
    panelState.textContent = "";
    await audio.play();
  } catch (err) {
    panelState.textContent = `Аудио: ${err instanceof Error ? err.message : String(err)}`;
  }
}

/** Выбор трека: текст + потоковое воспроизведение. */
export function selectTrack(track: Track, { wave = false }: { wave?: boolean } = {}): void {
  if (!wave) setWaveActive(false); // ручной выбор выключает автопродолжение волны
  const prevTrack = currentTrack;
  currentTrack = track;
  updateLikeBtn();
  playlistMenu.hide();
  void flushListen(prevTrack); // досчитываем предыдущий трек
  resetTracker();
  lastTimeupdate = null;
  panel.classList.remove("hidden");
  panelCover.src = track.coverUrl || "";
  panelTitle.textContent = track.title;
  panelArtist.textContent = track.artist;
  panelState.textContent = "Загружаю текст…";
  lyricsEl.innerHTML = "";
  syncedLines = [];
  // Ручная подстройка запоминается для каждого трека отдельно.
  resetSync(track.artist, track.title);
  updateSyncLabel();
  playBtn.disabled = true;

  void loadLyrics(track);
  void downloadAndPlay(track);
}

let playlistMenu!: { toggle: () => void; hide: () => void };

export function initPlayer(): void {
  playlistMenu = initPlaylistMenu({
    menu: playlistMenuEl,
    isAuthorized: () => getCurrentUser() != null,
    onNeedAuth: () => navBus.emit("auth:required", undefined),
    onDone: (message) => {
      panelState.textContent = message;
    },
    getTrack: () => currentTrack,
  });

  playBtn.addEventListener("click", () => {
    if (audio.paused) void audio.play();
    else audio.pause();
  });
  audio.addEventListener("play", () => (playBtn.textContent = "⏸"));
  audio.addEventListener("pause", () => (playBtn.textContent = "▶"));

  // Сдвиг по разнице длительностей (LRCLIB ↔ YouTube).
  audio.addEventListener("loadedmetadata", () => {
    computeAutoOffset(audio.duration);
    updateSyncLabel();
  });

  syncMinusBtn.addEventListener("click", () => {
    adjustManualOffset(-0.5);
    updateSyncLabel();
    updateHighlight();
  });
  syncPlusBtn.addEventListener("click", () => {
    adjustManualOffset(0.5);
    updateSyncLabel();
    updateHighlight();
  });

  audio.addEventListener("timeupdate", () => {
    updateHighlight();
    if (!getCurrentUser() || !currentTrack) {
      lastTimeupdate = audio.currentTime;
      return;
    }
    tickTimeupdate(lastTimeupdate, audio.currentTime);
    lastTimeupdate = audio.currentTime;
    if (shouldFlush()) void flushListen(currentTrack);
  });

  audio.addEventListener("pause", () => void flushListen(currentTrack));
  audio.addEventListener("ended", () => {
    void flushListen(currentTrack);
    playerEvents.emit("ended", undefined);
  });

  likeBtn.addEventListener("click", async () => {
    if (!currentTrack) return;
    if (!getCurrentUser()) {
      navBus.emit("auth:required", undefined);
      return;
    }
    const liked = await toggleLike(currentTrack);
    updateLikeBtn();
    if (liked && isWaveActive() && currentTrack.canonicalId) {
      // Лайк в режиме «Волна» дополнительно двигает вектор волны.
      sendWaveEvent(currentTrack.canonicalId, "like");
    }
  });

  addToPlaylistBtn.addEventListener("click", () => playlistMenu.toggle());

  initDownloadButton(downloadBtn, {
    getTrack: () => currentTrack,
    isAuthorized: () => getCurrentUser() != null,
    onNeedAuth: () => navBus.emit("auth:required", undefined),
    setState: (message) => {
      panelState.textContent = message;
    },
    getState: () => panelState.textContent ?? "",
  });

  // Клик вне выпадашки — закрыть её.
  document.addEventListener("click", (e) => {
    if (
      !playlistMenuEl.classList.contains("hidden") &&
      !playlistMenuEl.contains(e.target as Node) &&
      e.target !== addToPlaylistBtn
    ) {
      playlistMenu.hide();
    }
  });
}
