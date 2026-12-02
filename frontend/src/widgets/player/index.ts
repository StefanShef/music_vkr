//frontend\src\widgets\player\index.ts
import { getCurrentUser } from "../../entities/session/model";
import { artistApi } from "../../entities/artist/api";
import { trackApi } from "../../entities/track/api";
import { isLiked, toggleLike } from "../../features/like-track/model";
import {
  clearQueue,
  cycleMode,
  getMode,
  hasNext,
  hasPrev,
  moveNext,
  movePrev,
  normTitle,
  queueEvents,
  setQueue,
} from "../../features/play-queue/model";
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
import {
  initDownloadButton,
  isDownloaded,
} from "../../features/download-track/model";
import {
  canGoPrev,
  isWaveActive,
  sendWaveEvent,
  setWaveActive,
  waveAdvance,
  waveEvents,
  wavePrev,
} from "../../features/wave-session/model";
import { parseLrc } from "../../shared/lib/lrc";
import type { LyricLine } from "../../shared/lib/lrc";
import { formatGameTime } from "../../shared/lib/format";
import { Bus } from "../../shared/lib/bus";
import { navBus } from "../../shared/lib/nav";
import { openArtist } from "../../pages/artist";
import type { Track } from "../../shared/api/types";

/**
 * Нижняя панель: плеер + текст выбранного трека.
 * selectTrack() — единая точка выбора трека из любого места приложения.
 */

/** События плеера для внешних подписчиков (страница «Волна»). */
export const playerEvents = new Bus<{
  ended: void;
  error: void;
  playing: void;
}>();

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
const prevBtn = document.getElementById("prev-btn") as HTMLButtonElement;
const nextBtn = document.getElementById("next-btn") as HTMLButtonElement;
const modeBtn = document.getElementById("mode-btn") as HTMLButtonElement;
const waveControlsEl = document.getElementById("wave-controls") as HTMLElement;
const wavePanelPrev = document.getElementById(
  "wave-panel-prev",
) as HTMLButtonElement;
const wavePanelDislike = document.getElementById(
  "wave-panel-dislike",
) as HTMLButtonElement;
const wavePanelNeutral = document.getElementById(
  "wave-panel-neutral",
) as HTMLButtonElement;
const wavePanelLike = document.getElementById(
  "wave-panel-like",
) as HTMLButtonElement;
const seekbar = document.getElementById("seekbar") as HTMLElement;
const seekBuffered = document.getElementById("seek-buffered") as HTMLElement;
const seekPlayed = document.getElementById("seek-played") as HTMLElement;
const seekHandle = document.getElementById("seek-handle") as HTMLElement;
const seekCurrent = document.getElementById("seek-current") as HTMLElement;
const seekTotal = document.getElementById("seek-total") as HTMLElement;

let currentTrack: Track | null = null;
let syncedLines: LyricLine[] = [];
let lastTimeupdate: number | null = null;

/** Текст текущего трека: единое состояние для панели и полноэкранного режима. */
let lyricsData: {
  synced: LyricLine[] | null;
  plain: string | null;
  instrumental: boolean;
} = { synced: null, plain: null, instrumental: false };

// Полноэкранный экран текста («Т»): элемент создаётся в initPlayer().
let lyricsScreenEl: HTMLElement | null = null;
let lsLyricsEl: HTMLElement | null = null;

/** Заполнить обложку/название/исполнителя на полноэкранном экране текста. */
function fillLyricsScreenMeta(): void {
  if (!lyricsScreenEl || !currentTrack) return;
  const cover = lyricsScreenEl.querySelector<HTMLImageElement>(".ls-cover");
  if (cover) cover.src = currentTrack.coverUrl || "";
  const title = lyricsScreenEl.querySelector(".ls-title");
  if (title) title.textContent = currentTrack.title;
  const artist = lyricsScreenEl.querySelector(".ls-artist");
  if (artist) artist.textContent = currentTrack.artist;
}

/**
 * Поток /api/stream не знает свою длину (ffmpeg транскодирует на лету), поэтому
 * масштаб линии берём из метаданных трека. При серверной перемотке (ffmpeg -ss)
 * поток перезапускается с нуля — baseOffsetSec хранит, с какой секунды трека
 * идёт текущий поток; показываемое время = baseOffsetSec + audio.currentTime.
 */
let baseOffsetSec = 0;
let seekDragging = false;
let seekDragFrac = 0;

/** Длительность трека: из аудио, если известна, иначе из метаданных. */
function getDurationSec(): number {
  if (Number.isFinite(audio.duration) && audio.duration > 0) {
    return audio.duration;
  }
  const ms = currentTrack?.durationMs;
  return ms && ms > 0 ? ms / 1000 : NaN;
}

function displayTimeSec(): number {
  return baseOffsetSec + audio.currentTime;
}

/** До какой секунды трека уже получен поток (доступно для перемотки). */
function bufferedEndSec(): number {
  const b = audio.buffered;
  return b.length > 0 ? baseOffsetSec + b.end(b.length - 1) : baseOffsetSec;
}

function renderSeekbar(): void {
  const dur = getDurationSec();
  const played = seekDragging ? seekDragFrac * dur : displayTimeSec();
  // Если длительность неизвестна — масштаб по самой дальней точке буфера.
  const scale =
    Number.isFinite(dur) && dur > 0
      ? dur
      : Math.max(displayTimeSec(), bufferedEndSec(), 1);
  const playedPct = Math.min((played / scale) * 100, 100);
  const bufferedPct = Math.min((bufferedEndSec() / scale) * 100, 100);
  seekPlayed.style.width = `${playedPct}%`;
  seekHandle.style.left = `${playedPct}%`;
  seekBuffered.style.width = `${bufferedPct}%`;
  seekCurrent.textContent = formatGameTime(played * 1000);
  seekTotal.textContent =
    Number.isFinite(dur) && dur > 0 ? formatGameTime(dur * 1000) : "—";
  seekbar.setAttribute("aria-valuenow", String(Math.round(playedPct)));
}

function fracFromPointer(e: PointerEvent): number {
  const rect = seekbar.getBoundingClientRect();
  if (rect.width <= 0) return 0;
  return Math.min(Math.max((e.clientX - rect.left) / rect.width, 0), 1);
}

/** Перемотка на долю трека: внутри буфера — мгновенно, дальше — через сервер. */
function seekToFraction(frac: number): void {
  if (!currentTrack) return;
  const dur = getDurationSec();
  if (!Number.isFinite(dur) || dur <= 0) return;
  const target = Math.min(Math.max(frac, 0) * dur, dur - 0.5);
  // 1) Цель в уже полученной части потока — перематывает сам браузер.
  const s = audio.seekable;
  for (let i = 0; i < s.length; i += 1) {
    const start = baseOffsetSec + s.start(i);
    const end = baseOffsetSec + s.end(i);
    if (target >= start - 0.5 && target <= end) {
      audio.currentTime = Math.max(
        s.start(i),
        Math.min(target - baseOffsetSec, s.end(i)),
      );
      return;
    }
  }
  // 2) Цель за пределами полученного — перезапускаем стрим с ffmpeg -ss.
  if (isWaveBlob) return; // blob волны полностью seekable, сюда не попадём
  baseOffsetSec = target;
  void downloadAndPlay(currentTrack, undefined, target);
}

/* --- Прогрессивная докачка потока через MediaSource (MSE) --- *
 * Обычный <audio src=/api/stream> буферизует только небольшой запас вперёд.
 * Здесь мы сами тянем поток fetch'ем и скармливаем чанки в SourceBuffer:
 * буфер растёт, пока трек не докачается целиком — светлая полоса на линии
 * доходит до конца, и вся полученная часть доступна для перемотки. */

let mseAbort: AbortController | null = null;
let mseObjectUrl: string | null = null;
let isWaveBlob = false; // текущий src — готовый blob от «Волны»

/**
 * Намерение пользователя «играть». Разделяет установку потока и воспро-
 * изведение: буферизация (MSE-докачка) идёт независимо от паузы, а
 * автостарт звука происходит, только если пользователь не жамкнул pause.
 * Если play() прерывается pause() — это штатно, ошибкой не считаем.
 */
let wantPlaying = true;

/** Попытка воспроизведения: прерванный play — не ошибка потока. */
function tryPlay(): void {
  void audio.play().catch(() => {});
}

/** Остановить фоновую докачку (смена трека, закрытие панели). */
function stopMse(): void {
  mseAbort?.abort();
  mseAbort = null;
  if (mseObjectUrl) {
    URL.revokeObjectURL(mseObjectUrl);
    mseObjectUrl = null;
  }
}

/**
 * Проигрывание потока через MSE. Возвращает false, если MSE недоступен
 * или поток упал — тогда вызывающий код откатывается на обычный src.
 * При штатной отмене (смена трека) возвращает true: fallback не нужен.
 */
async function playViaMse(url: string): Promise<boolean> {
  if (
    typeof MediaSource === "undefined" ||
    !MediaSource.isTypeSupported("audio/mpeg")
  ) {
    return false;
  }
  stopMse();
  const ctrl = new AbortController();
  mseAbort = ctrl;
  const ms = new MediaSource();
  mseObjectUrl = URL.createObjectURL(ms);
  audio.src = mseObjectUrl;
  try {
    await new Promise<void>((resolve) => {
      ms.addEventListener("sourceopen", () => resolve(), { once: true });
    });
    const sb = ms.addSourceBuffer("audio/mpeg");
    const resp = await fetch(url, { signal: ctrl.signal });
    if (!resp.ok || !resp.body) throw new Error(`HTTP ${resp.status}`);
    const reader = resp.body.getReader();
    const pending: Uint8Array[] = [];
    let streamDone = false;
    let started = false;
    const pump = () => {
      if (sb.updating) return;
      const chunk = pending.shift();
      if (chunk) {
        try {
          sb.appendBuffer(chunk as BufferSource);
        } catch {
          // Буфер переполнен (QuotaExceeded) — вернём чанк и повторим позже.
          pending.unshift(chunk);
          setTimeout(pump, 500);
        }
        return;
      }
      if (streamDone && ms.readyState === "open") {
        try {
          ms.endOfStream(); // после этого audio.duration станет точной
        } catch {
          /* уже закрыт */
        }
      }
    };
    sb.addEventListener("updateend", pump);
    for (;;) {
      const { value, done } = await reader.read();
      if (done) {
        streamDone = true;
        pump();
        break;
      }
      if (value?.length) {
        pending.push(value);
        pump();
      }
      // Автостарт звука — только если пользователь не поставил паузу;
      // сама докачка потока от паузы не зависит и продолжается.
      if (
        !started &&
        wantPlaying &&
        audio.buffered.length > 0 &&
        audio.buffered.end(audio.buffered.length - 1) > 0.5
      ) {
        started = true;
        tryPlay();
      }
    }
    if (!started && wantPlaying) tryPlay(); // очень короткий трек
    return true;
  } catch (err) {
    if (ctrl.signal.aborted) return true; // смена трека — это не ошибка
    console.warn("MSE-стрим не удался, откат на обычный поток:", err);
    stopMse();
    return false;
  }
}

async function downloadAndPlay(track: Track, srcOverride?: string, seekSec = 0): Promise<void> {
  try {
    // Потоковое воспроизведение: файл не скачивается. MSE докачивает трек
    // до конца в фоне; Волна может передать готовый blob-URL (srcOverride)
    // для мгновенного старта. seekSec>0 — серверная перемотка (ffmpeg -ss).
    isWaveBlob = !!srcOverride;
    let mseStarted = false;
    if (srcOverride) {
      stopMse();
      audio.src = srcOverride;
    } else {
      const url = trackApi.streamUrl(track, seekSec);
      mseStarted = await playViaMse(url);
      if (!mseStarted) audio.src = url; // браузер без MSE — обычный поток
    }
    playBtn.disabled = false;
    panelState.textContent = "";
    if (!mseStarted && wantPlaying) tryPlay();
  } catch (err) {
    panelState.textContent = `Аудио: ${err instanceof Error ? err.message : String(err)}`;
  }
}

export function getCurrentTrack(): Track | null {
  return currentTrack;
}

export function pauseMainAudio(): void {
  wantPlaying = false; // внешняя пауза отменяет автостарт потока
  audio.pause();
}

function updateLikeBtn(): void {
  const liked = currentTrack != null && isLiked(currentTrack);
  likeBtn.classList.toggle("liked", liked);
  likeBtn.innerHTML = liked ? ICON_HEART_FILLED : ICON_HEART_OUTLINE;
  // Сердечко на полноэкранном экране текста дублирует состояние.
  const lsLike = lyricsScreenEl?.querySelector(".ls-like");
  if (lsLike) {
    lsLike.classList.toggle("liked", liked);
    lsLike.innerHTML = liked ? ICON_HEART_FILLED : ICON_HEART_OUTLINE;
  }
}

/** Подсветка иконки скачивания: жёлтая, если трек уже в «Скачанном». */
function updateDownloadBtn(): void {
  const done = currentTrack != null && isDownloaded(currentTrack);
  downloadBtn.classList.toggle("downloaded", done);
}

/** Обновить сердечко снаружи (после загрузки likedIds). */
export function refreshLikeBtn(): void {
  updateLikeBtn();
}

/** Обновить иконку скачивания снаружи (после загрузки downloadedIds). */
export function refreshDownloadBtn(): void {
  updateDownloadBtn();
}

function updateSyncLabel(): void {
  syncValueEl.textContent = `${totalOffset().toFixed(1)}с`;
  const lsVal = lyricsScreenEl?.querySelector(".ls-sync-value");
  if (lsVal) lsVal.textContent = syncValueEl.textContent;
}

function updateHighlight(): void {
  if (syncedLines.length === 0) return;
  const active = activeLineIndex(syncedLines, displayTimeSec());
  const roots: HTMLElement[] = [lyricsEl];
  // Скрытый экран не подсвечиваем и не скроллим.
  if (
    lsLyricsEl &&
    lyricsScreenEl &&
    !lyricsScreenEl.classList.contains("hidden")
  ) {
    roots.push(lsLyricsEl);
  }
  for (const root of roots) {
    root
      .querySelectorAll("p.active")
      .forEach((p) => p.classList.remove("active"));
    if (active >= 0) {
      const el = root.querySelector(`p[data-line="${active}"]`);
      el?.classList.add("active");
      el?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    }
  }
}

/** Отрисовать текущий текст в контейнер (панель или полноэкранный режим). */
function renderLyricsInto(el: HTMLElement): void {
  if (lyricsData.synced) {
    el.innerHTML = lyricsData.synced
      .map((l, i) => `<p data-line="${i}">${l.text}</p>`)
      .join("");
  } else if (lyricsData.plain) {
    el.innerHTML = lyricsData.plain
      .split("\n")
      .map((l) => `<p>${l || "&nbsp;"}</p>`)
      .join("");
  } else {
    el.innerHTML = `<p class="muted">${lyricsData.instrumental ? "Инструментал" : "Текст не найден"}</p>`;
  }
}

async function loadLyrics(track: Track): Promise<void> {
  try {
    const data = await trackApi.getLyrics(track);
    setRefDuration(data.refDuration ?? null);
    lyricsData = {
      synced: data.synced ? parseLrc(data.synced) : null,
      plain: data.plain ?? null,
      instrumental: data.instrumental ?? false,
    };
    syncedLines = lyricsData.synced ?? [];
    renderLyricsInto(lyricsEl);
    if (lsLyricsEl) renderLyricsInto(lsLyricsEl);

    if (lyricsData.synced) {
      panelState.textContent = "Текст синхронизирован · подключаю поток…";
    } else if (lyricsData.plain) {
      panelState.textContent = "Текст без синхронизации · подключаю поток…";
    } else {
      panelState.textContent = "Подключаю поток…";
    }
  } catch {
    lyricsData = { synced: null, plain: null, instrumental: false };
    lyricsEl.innerHTML = `<p class="muted">Не удалось загрузить текст</p>`;
    if (lsLyricsEl) lsLyricsEl.innerHTML = lyricsEl.innerHTML;
  }
}

/** Исходные (непродублированные) тексты названия/автора по элементам.
    Без этого каждый вызов setupMarquee брал бы textContent, в котором
    уже лежат копии «текст • текст • », и дублировал бы их снова. */
const pmOriginals = new WeakMap<HTMLElement, string>();

/** Бегущая строка, если текст не влезает (как в Яндекс Музыке).
    Работает в компактных видах панели — свёрнутой (collapsed) и
    свёрнутом окошке (minimized, кнопка «Свернуть панель плеера»);
    в развёрнутой панели текст статичен.
    Классы pm-* уникальны: .marquee-track занят лентой трендов. */
function setupMarquee(el: HTMLElement | null): void {
  if (!el) return;
  // Если в элементе уже наш span — textContent содержит продублированный
  // текст, берём сохранённый оригинал. Иначе (новый трек в applyTrack
  // перезаписал textContent) — запоминаем новый текст как оригинал.
  const hasOurSpan =
    el.firstElementChild?.classList.contains("pm-track") ?? false;
  let text = pmOriginals.get(el);
  if (!hasOurSpan || text === undefined) {
    text = el.textContent ?? "";
    pmOriginals.set(el, text);
  }
  el.innerHTML = "";
  const trackEl = document.createElement("span");
  trackEl.className = "pm-track";
  trackEl.textContent = text;
  el.appendChild(trackEl);
  const compact =
    panel.classList.contains("collapsed") ||
    panel.classList.contains("minimized");
  if (!compact) return;
  requestAnimationFrame(() => {
    // Видимая ширина — до ближайшей кнопки справа (паузы): блоки
    // названия/автора могут формально тянуться ПОД кнопку, и тогда
    // проверка «влезает ли текст» по ширине блока врёт — текст
    // обрезан, а проверка считает, что всё помещается.
    const boxRect = el.getBoundingClientRect();
    let boxWidth = boxRect.width;
    const playBtn = panel.querySelector(".play-btn");
    if (playBtn) {
      const btnLeft = playBtn.getBoundingClientRect().left;
      const visible = btnLeft - boxRect.left - 8; // 8px воздух до кнопки
      if (visible > 0) boxWidth = Math.min(boxWidth, visible);
    }
    const textWidth = trackEl.getBoundingClientRect().width;
    if (textWidth <= boxWidth + 1) return; // влезает — не крутим
    const copy = `${text} • `;
    trackEl.textContent = copy + copy; // две одинаковые копии — бесшовный цикл
    trackEl.classList.add("pm-run");
  });
}

/** Отрисовка и воспроизведение трека без смены контекста (очереди/волны). */
function applyTrack(track: Track, srcOverride?: string): void {
  const prevTrack = currentTrack;
  currentTrack = track;
  baseOffsetSec = 0; // новый трек — поток с самого начала
  wantPlaying = true; // выбор трека = намерение играть (автостарт потока)
  renderSeekbar();
  updateLikeBtn();
  updateDownloadBtn();
  playlistMenu.hide();
  void flushListen(prevTrack); // досчитываем предыдущий трек
  resetTracker();
  lastTimeupdate = null;
  panel.classList.remove("hidden");
  panelCover.src = track.coverUrl || "";
  panelTitle.textContent = track.title;
  panelArtist.textContent = track.artist;
  setupMarquee(panelTitle);
  setupMarquee(panelArtist);
  panelState.textContent = "Загружаю текст…";
  lyricsEl.innerHTML = "";
  syncedLines = [];
  lyricsData = { synced: null, plain: null, instrumental: false };
  if (lsLyricsEl) lsLyricsEl.innerHTML = "";
  fillLyricsScreenMeta();
  // Ручная подстройка запоминается для каждого трека отдельно.
  resetSync(track.artist, track.title);
  updateSyncLabel();
  playBtn.disabled = true;

  void loadLyrics(track);
  void downloadAndPlay(track, srcOverride);
}

// Ленивая очередь исполнителя: трек запущен вне списка (поиск, чарт) —
// подгружаем треки его исполнителя и, если трек там есть, делаем их очередью.
let artistQueueGen = 0;

async function loadArtistQueue(track: Track): Promise<void> {
  const gen = ++artistQueueGen;
  if (!track.artist) return;
  try {
    const data = await artistApi.getArtist(track.artist);
    if (gen !== artistQueueGen) return; // за время запроса выбрали другой трек
    const expected = normTitle(track.title);
    const idx = data.tracks.findIndex((t) => normTitle(t.title) === expected);
    if (idx >= 0) setQueue(data.tracks, idx, data.name);
  } catch {
    // Исполнитель не найден — остаёмся без очереди.
  }
}

/** Опции выбора трека: очередь — список контекста, из которого запущен трек. */
export interface SelectTrackOptions {
  wave?: boolean;
  srcOverride?: string;
  queue?: Track[];
  queueIndex?: number;
  queueLabel?: string;
}

/** Выбор трека: текст + потоковое воспроизведение (+ очередь контекста). */
export function selectTrack(
  track: Track,
  { wave = false, srcOverride, queue, queueIndex, queueLabel }: SelectTrackOptions = {},
): void {
  if (!wave) setWaveActive(false); // ручной выбор выключает автопродолжение волны
  if (queue && queueIndex != null && queueIndex >= 0) {
    artistQueueGen += 1; // отменяем ленивую подгрузку очереди
    setQueue(queue, queueIndex, queueLabel ?? "");
  } else if (!wave) {
    clearQueue();
    void loadArtistQueue(track);
  }
  applyTrack(track, srcOverride);
}

/** Переход по очереди контекста (кнопки ‹ › в панели). */
function playQueueNext(): void {
  const track = moveNext();
  if (track) applyTrack(track);
}

function playQueuePrev(): void {
  const track = movePrev();
  if (track) applyTrack(track);
}

/** Иконки и подсказки кнопки режима воспроизведения (одна кнопка-цикл). */
const ICON_HEART_OUTLINE = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/></svg>`;
const ICON_HEART_FILLED = `<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/></svg>`;
const ICON_PLAY = `<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5.14v14l11-7-11-7z"/></svg>`;
const ICON_PAUSE = `<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/></svg>`;
const ICON_MINIMIZE = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 14h6v6"/><path d="M20 10h-6V4"/><path d="m14 10 7-7"/><path d="m3 21 7-7"/></svg>`;
const ICON_EXPAND = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 3h6v6"/><path d="M9 21H3v-6"/><path d="M21 3l-7 7"/><path d="M3 21l7-7"/></svg>`;

const ICON_VOLUME_HIGH = `<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M3 9v6h4l5 5V4L7 9H3z"/><path d="M16 8.83a4.5 4.5 0 0 1 0 6.34"/><path d="M18.8 6.1a8 8 0 0 1 0 11.8"/></svg>`;
const ICON_VOLUME_LOW = `<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M3 9v6h4l5 5V4L7 9H3z"/><path d="M16.5 12a4.5 4.5 0 0 0-2.6-4.08v8.16A4.5 4.5 0 0 0 16.5 12z"/></svg>`;
const ICON_VOLUME_MUTED = `<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M3 9v6h4l5 5V4L7 9H3z"/><path d="m16 9 5 6M21 9l-5 6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>`;

const MODE_ICONS: Record<string, string> = {
  off: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m17 2 4 4-4 4"/><path d="M3 11v-1a4 4 0 0 1 4-4h14"/><path d="m7 22-4-4 4-4"/><path d="M21 13v1a4 4 0 0 1-4 4H3"/></svg>`,
  one: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m17 2 4 4-4 4"/><path d="M3 11v-1a4 4 0 0 1 4-4h14"/><path d="m7 22-4-4 4-4"/><path d="M21 13v1a4 4 0 0 1-4 4H3"/><path d="M11 10h1v4"/></svg>`,
  shuffle: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 18h1.4c1.3 0 2.5-.6 3.3-1.7l6.1-8.6c.7-1.1 2-1.7 3.3-1.7H22"/><path d="m18 2 4 4-4 4"/><path d="M2 6h1.9c1.5 0 2.9.9 3.6 2.2"/><path d="M22 18h-5.9c-1.3 0-2.6-.7-3.3-1.8l-.5-.8"/><path d="m18 14 4 4-4 4"/></svg>`,
  all: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m17 2 4 4-4 4"/><path d="M3 11v-1a4 4 0 0 1 4-4h14"/><path d="m7 22-4-4 4-4"/><path d="M21 13v1a4 4 0 0 1-4 4H3"/><circle cx="12" cy="12" r="1.5" fill="currentColor"/></svg>`,
};
const MODE_TITLES: Record<string, string> = {
  off: "Режим: без повтора",
  one: "Режим: повтор одного трека",
  shuffle: "Режим: случайный порядок",
  all: "Режим: повтор очереди",
};

/** Состояние кнопок очереди и видимость кнопок волны. */
function updateQueueButtons(): void {
  const wave = isWaveActive();
  const mode = getMode();
  prevBtn.disabled = wave || !hasPrev();
  nextBtn.disabled = wave || !hasNext();
  modeBtn.classList.toggle("active", mode !== "off");
  modeBtn.innerHTML = MODE_ICONS[mode] ?? MODE_ICONS.off;
  modeBtn.title = MODE_TITLES[mode] ?? MODE_TITLES.off;
  waveControlsEl.classList.toggle("hidden", !wave);
  wavePanelPrev.disabled = !canGoPrev();
  // На экране текста ‹ › не гасим из-за пустой очереди —
  // там есть ленивая подгрузка (goScreenPrev/goScreenNext).
  // Недоступны только в режиме волны (у волны свои кнопки).
  const lsPrev = lyricsScreenEl?.querySelector<HTMLButtonElement>(".ls-prev");
  const lsNext = lyricsScreenEl?.querySelector<HTMLButtonElement>(".ls-next");
  if (lsPrev) lsPrev.disabled = wave;
  if (lsNext) lsNext.disabled = wave;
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

  // --- Клик по исполнителю в панели: переход на его страницу ---
  // Прямой импорт вместо события шины: pages/artist сам тянет selectTrack
  // из этого модуля, но цикл на уровне функций безопасен — связывание
  // происходит в рантайме, а не при загрузке модулей.
  panelArtist.classList.add("panel-artist-link");
  panelArtist.title = "Перейти к исполнителю";
  panelArtist.addEventListener("click", () => {
    const name = currentTrack?.artist?.trim();
    if (!name) return;
    void openArtist(name);
  });

  // --- Громкость: кнопка-переключатель + ползунок, раскрывающийся при наведении ---
  const volumeBtn = document.getElementById(
    "volume-btn",
  ) as HTMLButtonElement | null;
  const volumeSlider = document.getElementById(
    "volume-slider",
  ) as HTMLInputElement | null;

  if (volumeBtn && volumeSlider) {
    const VOLUME_KEY = "tuneroom-volume";
    let lastVolume = 1;

    const renderVolume = (): void => {
      const v = audio.muted ? 0 : audio.volume;
      const pct = Math.round(v * 100);
      volumeSlider.value = String(pct);
      volumeSlider.style.setProperty("--vol", `${pct}%`);
      volumeBtn.innerHTML =
        v === 0
          ? ICON_VOLUME_MUTED
          : v < 0.5
            ? ICON_VOLUME_LOW
            : ICON_VOLUME_HIGH;
      volumeBtn.title = v === 0 ? "Включить звук" : `Громкость: ${pct}%`;
    };

    volumeSlider.addEventListener("input", () => {
      audio.muted = false;
      const v = Math.min(Math.max(Number(volumeSlider.value) / 100, 0), 1);
      audio.volume = v;
      if (v > 0) {
        lastVolume = v;
        localStorage.setItem(VOLUME_KEY, String(v));
      }
      renderVolume();
    });

    volumeBtn.addEventListener("click", () => {
      if (audio.muted || audio.volume === 0) {
        audio.muted = false;
        audio.volume = lastVolume > 0 ? lastVolume : 0.8;
        localStorage.setItem(VOLUME_KEY, String(audio.volume));
      } else {
        lastVolume = audio.volume;
        audio.muted = true;
      }
      renderVolume();
    });

    const savedVolume = Number(localStorage.getItem(VOLUME_KEY));
    if (Number.isFinite(savedVolume) && savedVolume > 0) {
      audio.volume = Math.min(savedVolume, 1);
      lastVolume = audio.volume;
    }
    renderVolume();
  }

    // --- Полноэкранный экран текста песни (кнопка «Т») ---
  // Слева — обложка, название, исполнитель, управление; справа — текст.
  // Кнопки экрана кликают по «настоящим» кнопкам панели: вся логика
  // (очередь, волна, лайк с авторизацией, подстройка синхронизации)
  // остаётся в одном месте.
  const lyricsScreenBtn = document.getElementById("lyrics-screen-btn");
  const screen = document.createElement("div");
  screen.id = "lyrics-screen";
  screen.className = "lyrics-screen hidden";
  screen.innerHTML = `
    <button class="ls-close" type="button" title="Закрыть (Esc)" aria-label="Закрыть">
      <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>
    </button>
    <div class="ls-left">
      <img class="ls-cover" alt="Обложка" />
      <div class="ls-title"></div>
      <div class="ls-artist" title="Перейти к исполнителю"></div>
      <div class="ls-controls">
        <button class="ls-prev icon-btn" type="button" title="Предыдущий трек">
          <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M6 6h2v12H6zm3.5 6 8.5 6V6z"/></svg>
        </button>
        <button class="ls-play" type="button" title="Играть / пауза">
          <svg viewBox="0 0 24 24" width="28" height="28" fill="currentColor" aria-hidden="true"><path d="M8 5.14v14l11-7-11-7z"/></svg>
        </button>
        <button class="ls-next icon-btn" type="button" title="Следующий трек">
          <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M16 6h2v12h-2zm-2 6L5.5 6v12z"/></svg>
        </button>
        <button class="ls-like icon-btn" type="button" title="Мне нравится">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/></svg>
        </button>
      </div>
      <div class="ls-sync" title="Подстройка синхронизации текста">
        <button class="ls-sync-minus sync-btn" type="button" aria-label="Сдвиг текста назад">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M5 12h14"/></svg>
        </button>
        <span class="ls-sync-value sync-value">0.0с</span>
        <button class="ls-sync-plus sync-btn" type="button" aria-label="Сдвиг текста вперёд">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M5 12h14"/><path d="M12 5v14"/></svg>
        </button>
      </div>
    </div>
    <div class="ls-right">
      <div class="ls-lyrics"></div>
    </div>
  `;
  document.body.appendChild(screen);
  lyricsScreenEl = screen;
  lsLyricsEl = screen.querySelector(".ls-lyrics");

  const openScreen = (): void => {
    if (!currentTrack) return;
    fillLyricsScreenMeta();
    screen.classList.remove("hidden");
    document.body.classList.add("lyrics-screen-open");
  };
  const closeScreen = (): void => {
    screen.classList.add("hidden");
    document.body.classList.remove("lyrics-screen-open");
  };

  lyricsScreenBtn?.addEventListener("click", () => {
    if (screen.classList.contains("hidden")) openScreen();
    else closeScreen();
  });
  screen.querySelector(".ls-close")?.addEventListener("click", closeScreen);
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !screen.classList.contains("hidden")) {
      closeScreen();
    }
  });
    // ‹ › на экране текста: идём напрямую по очереди; если её ещё нет
  // (трек из чарта/поиска), лениво поднимаем треки исполнителя и повторяем —
  // иначе клик по disabled-кнопке панели просто глушился.
  const goScreenPrev = (): void => {
    if (isWaveActive() || !currentTrack) return;
    if (hasPrev()) {
      playQueuePrev();
      return;
    }
    void loadArtistQueue(currentTrack).then(() => {
      if (hasPrev()) playQueuePrev();
    });
  };
  const goScreenNext = (): void => {
    if (isWaveActive() || !currentTrack) return;
    if (hasNext()) {
      playQueueNext();
      return;
    }
    void loadArtistQueue(currentTrack).then(() => {
      if (hasNext()) playQueueNext();
    });
  };
  screen.querySelector(".ls-prev")?.addEventListener("click", goScreenPrev);
  screen.querySelector(".ls-next")?.addEventListener("click", goScreenNext);
  screen.querySelector(".ls-play")?.addEventListener("click", () => playBtn.click());
  screen.querySelector(".ls-like")?.addEventListener("click", () => likeBtn.click());
  screen.querySelector(".ls-sync-minus")?.addEventListener("click", () => syncMinusBtn.click());
  screen.querySelector(".ls-sync-plus")?.addEventListener("click", () => syncPlusBtn.click());
  screen.querySelector(".ls-artist")?.addEventListener("click", () => {
    const name = currentTrack?.artist?.trim();
    if (!name) return;
    void openArtist(name);
  });

  playBtn.addEventListener("click", () => {
    if (audio.paused) {
      wantPlaying = true;
      tryPlay();
    } else {
      wantPlaying = false;
      audio.pause();
    }
  });
    const syncScreenPlayIcon = (): void => {
    const lsPlay = lyricsScreenEl?.querySelector(".ls-play");
    if (lsPlay) lsPlay.innerHTML = audio.paused ? ICON_PLAY : ICON_PAUSE;
  };
  audio.addEventListener("play", () => {
    playBtn.innerHTML = ICON_PAUSE;
    syncScreenPlayIcon();
    playerEvents.emit("playing", undefined);
  });
  audio.addEventListener("pause", () => {
    playBtn.innerHTML = ICON_PLAY;
    syncScreenPlayIcon();
  });
  // Ошибка загрузки/декодирования (битый поток, 502 от /api/stream):
  // сообщаем снаружи — «Волна» по этому событию пропускает трек.
  audio.addEventListener("error", () => {
    if (!currentTrack) return;
    panelState.textContent = "Не удалось воспроизвести трек";
    playerEvents.emit("error", undefined);
  });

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
    renderSeekbar();
    updateHighlight();
    if (!getCurrentUser() || !currentTrack) {
      lastTimeupdate = audio.currentTime;
      return;
    }
    tickTimeupdate(lastTimeupdate, audio.currentTime);
    lastTimeupdate = audio.currentTime;
    if (shouldFlush()) void flushListen(currentTrack);
  });

  // Обновление шкалы буфера/позиции по событиям загрузки.
  audio.addEventListener("progress", renderSeekbar);
  audio.addEventListener("durationchange", renderSeekbar);
  audio.addEventListener("loadedmetadata", renderSeekbar);
  audio.addEventListener("emptied", renderSeekbar);

  // Перетаскивание ползунка (pointer capture — работает и мышью, и тачем).
  seekbar.addEventListener("pointerdown", (e) => {
    if (!currentTrack) return;
    seekDragging = true;
    seekbar.classList.add("dragging");
    seekbar.setPointerCapture(e.pointerId);
    seekDragFrac = fracFromPointer(e);
    renderSeekbar();
  });
  seekbar.addEventListener("pointermove", (e) => {
    if (!seekDragging) return;
    seekDragFrac = fracFromPointer(e);
    renderSeekbar();
  });
  seekbar.addEventListener("pointerup", (e) => {
    if (!seekDragging) return;
    seekDragging = false;
    seekbar.classList.remove("dragging");
    seekToFraction(fracFromPointer(e));
    renderSeekbar();
  });
  seekbar.addEventListener("pointercancel", () => {
    seekDragging = false;
    seekbar.classList.remove("dragging");
    renderSeekbar();
  });
  // Клавиатура: стрелки ±5с, Home/End — в начало/конец.
  seekbar.addEventListener("keydown", (e) => {
    if (!currentTrack) return;
    const dur = getDurationSec();
    if (!Number.isFinite(dur) || dur <= 0) return;
    let target: number | null = null;
    if (e.key === "ArrowLeft") target = displayTimeSec() - 5;
    else if (e.key === "ArrowRight") target = displayTimeSec() + 5;
    else if (e.key === "Home") target = 0;
    else if (e.key === "End") target = dur - 0.5;
    if (target == null) return;
    e.preventDefault();
    seekToFraction(target / dur);
    renderSeekbar();
  });

  audio.addEventListener("pause", () => void flushListen(currentTrack));
  audio.addEventListener("ended", () => {
    void flushListen(currentTrack);
    if (isWaveActive()) {
      // Волна сама решает, что играть дальше (нейтральный переход).
      playerEvents.emit("ended", undefined);
      return;
    }
    if (getMode() === "one") {
      audio.currentTime = 0;
      void audio.play();
      return;
    }
    if (hasNext()) playQueueNext();
  });

  // Кнопки очереди и цикл режима воспроизведения.
  prevBtn.addEventListener("click", playQueuePrev);
  nextBtn.addEventListener("click", playQueueNext);
  modeBtn.addEventListener("click", () => {
    cycleMode();
    updateQueueButtons();
  });
  queueEvents.on("changed", updateQueueButtons);

  // Кнопки волны в панели: сессия живёт, даже когда страница волны свёрнута.
  wavePanelPrev.addEventListener("click", wavePrev);
  wavePanelDislike.addEventListener("click", () => void waveAdvance("session_dislike"));
  wavePanelNeutral.addEventListener("click", () => void waveAdvance("session_neutral"));
  wavePanelLike.addEventListener("click", () => void waveAdvance("session_like"));
  waveEvents.on("active", updateQueueButtons);
  waveEvents.on("track", ({ track, srcOverride }) => {
    // Повторная эмиссия того же трека (переоткрытие страницы волны) —
    // воспроизведение не перезапускаем.
    if (
      currentTrack?.canonicalId &&
      currentTrack.canonicalId === track.canonicalId
    ) {
      return;
    }
    applyTrack(track, srcOverride);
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
    onDownloaded: updateDownloadBtn,
  });

  // Клик вне выпадашки — закрыть её.
  document.addEventListener("click", (e) => {
    if (
      !playlistMenuEl.classList.contains("hidden") &&
      !playlistMenuEl.contains(e.target as Node) &&
      !addToPlaylistBtn.contains(e.target as Node)
    ) {
      playlistMenu.hide();
    }
  });

  const toggleLyricsBtn = document.getElementById("toggle-lyrics-btn");
  const minimizePanelBtn = document.getElementById("minimize-panel-btn");
  const closePanelBtn = document.getElementById("close-panel-btn");

  if (toggleLyricsBtn) {
    toggleLyricsBtn.addEventListener("click", () => {
      if (panel.classList.contains("minimized")) {
        panel.classList.remove("minimized");
        document.body.classList.remove("panel-is-minimized");
        if (minimizePanelBtn) {
          minimizePanelBtn.innerHTML = ICON_MINIMIZE;
          minimizePanelBtn.title = "Свернуть панель плеера";
        }
      }
      panel.classList.toggle("collapsed");
      document.body.classList.toggle(
        "panel-is-collapsed",
        panel.classList.contains("collapsed"),
      );
      setupMarquee(panelTitle);
      setupMarquee(panelArtist);
    });
  }

  if (minimizePanelBtn) {
    minimizePanelBtn.addEventListener("click", () => {
      const minimized = panel.classList.toggle("minimized");
      document.body.classList.toggle("panel-is-minimized", minimized);
      minimizePanelBtn.innerHTML = minimized ? ICON_EXPAND : ICON_MINIMIZE;
      minimizePanelBtn.title = minimized
        ? "Развернуть панель плеера"
        : "Свернуть панель плеера";
      // Бегущая строка: запустить в окошке / остановить при развороте.
      setupMarquee(panelTitle);
      setupMarquee(panelArtist);
    });
  }

  if (closePanelBtn) {
    closePanelBtn.addEventListener("click", () => {
      void flushListen(currentTrack);
      resetTracker();
      lastTimeupdate = null;
      currentTrack = null;

      stopMse();
      wantPlaying = false;
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
      playBtn.innerHTML = ICON_PLAY;

      playlistMenu.hide();
      panel.classList.add("hidden");
      screen.classList.add("hidden");
      document.body.classList.remove("lyrics-screen-open");
      panel.classList.remove("minimized", "collapsed");
      document.body.classList.remove("panel-is-collapsed", "panel-is-minimized");

      if (minimizePanelBtn) {
        minimizePanelBtn.innerHTML = ICON_MINIMIZE;
        minimizePanelBtn.title = "Свернуть панель плеера";
      }
    });
  }
}