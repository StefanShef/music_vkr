import { showView } from "../../app/router";
import { requireAuth } from "../../features/auth/model";
import {
  canGoPrev,
  ensureWaveSession,
  isWaveActive,
  waveAdvance,
  waveEvents,
  wavePrev,
} from "../../features/wave-session/model";
import type { Track } from "../../shared/api/types";
import { playerEvents } from "../../widgets/player";

/**
 * «Моя волна»: бесконечная персональная лента (тонкое представление).
 * Вся логика сеанса — в features/wave-session: страницу можно свернуть,
 * трек продолжит играть, автопродолжение по концу трека не прервётся,
 * а кнопки оценок останутся доступны в панели плеера.
 */

const waveBackBtn = document.getElementById(
  "wave-back-btn",
) as HTMLButtonElement;
const waveCover = document.getElementById("wave-cover") as HTMLImageElement;
const waveTitle = document.getElementById("wave-title") as HTMLElement;
const waveArtist = document.getElementById("wave-artist") as HTMLElement;
const waveStatus = document.getElementById("wave-status") as HTMLElement;
const wavePrevBtn = document.getElementById(
  "wave-prev-btn",
) as HTMLButtonElement;
const waveDislikeBtn = document.getElementById(
  "wave-dislike-btn",
) as HTMLButtonElement;
const waveNeutralBtn = document.getElementById(
  "wave-neutral-btn",
) as HTMLButtonElement;
const waveLikeBtn = document.getElementById(
  "wave-like-btn",
) as HTMLButtonElement;

/** Счётчик подряд упавших треков — защита от бесконечного авто-пропуска. */
let consecutiveErrors = 0;

function renderTrack(track: Track): void {
  waveCover.src = track.coverUrl || "";
  waveTitle.textContent = track.title;
  waveArtist.textContent = track.artist;
  wavePrevBtn.disabled = !canGoPrev();
}

function renderStatus(message: string | null): void {
  if (!message) {
    waveStatus.classList.add("hidden");
    return;
  }
  waveStatus.classList.remove("hidden");
  waveStatus.textContent = message;
}

export function openWave(): void {
  if (!requireAuth()) return;
  showView("wave-view");
  // Если сессия уже идёт (страницу сворачивали) — покажет текущий трек,
  // иначе начнёт новый сеанс.
  void ensureWaveSession();
}

export function initWavePage(): void {
  waveBackBtn.addEventListener("click", () => {
    // Сессия НЕ завершается: волна играет дальше, кнопки — в панели плеера.
    showView("main-view");
  });
  wavePrevBtn.addEventListener("click", wavePrev);
  waveDislikeBtn.addEventListener("click", () => void waveAdvance("session_dislike"));
  waveNeutralBtn.addEventListener("click", () => void waveAdvance("session_neutral"));
  waveLikeBtn.addEventListener("click", () => void waveAdvance("session_like"));

  waveEvents.on("track", ({ track }) => renderTrack(track));
  waveEvents.on("status", renderStatus);

  // Конец трека в волне — нейтральный переход к следующему.
  playerEvents.on("ended", () => {
    if (!isWaveActive()) return;
    void waveAdvance("session_neutral");
  });

  // Битый трек (ошибка декодирования/потока) — пропускаем автоматически.
  // Если падают несколько треков подряд, останавливаемся: проблема в сети.
  playerEvents.on("playing", () => {
    consecutiveErrors = 0;
  });
  playerEvents.on("error", () => {
    if (!isWaveActive()) return;
    consecutiveErrors += 1;
    if (consecutiveErrors >= 3) {
      renderStatus("Не удаётся воспроизвести треки — проверьте подключение");
      return;
    }
    renderStatus("Трек недоступен, пропускаю…");
    void waveAdvance("session_neutral");
  });
}
