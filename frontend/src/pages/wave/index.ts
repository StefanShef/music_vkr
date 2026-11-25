import { showView } from "../../app/router";
import type { WaveEventAction } from "../../entities/wave/api";
import { waveApi } from "../../entities/wave/api";
import { requireAuth } from "../../features/auth/model";
import {
  canGoPrev,
  currentTrack,
  isWaveActive,
  prevTrack,
  pushTrack,
  sendWaveEvent,
  setWaveActive,
  startWaveSession,
} from "../../features/wave-session/model";
import type { Track } from "../../shared/api/types";
import { playerEvents, selectTrack } from "../../widgets/player";

/**
 * «Моя волна»: бесконечная персональная лента.
 * Кнопки «Дальше» с тремя оценками влияют на подбор только в рамках сеанса.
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

function renderWaveTrack(data: Track): void {
  waveCover.src = data.coverUrl || "";
  waveTitle.textContent = data.title;
  waveArtist.textContent = data.artist;
  selectTrack(data, { wave: true }); // панель + потоковое воспроизведение
}

function setWaveButtons(disabled: boolean): void {
  waveDislikeBtn.disabled = disabled;
  waveNeutralBtn.disabled = disabled;
  waveLikeBtn.disabled = disabled;
  wavePrevBtn.disabled = disabled || !canGoPrev();
}

/** action — оценка уходящего трека: session_like | session_neutral | session_dislike. */
async function waveNext(action: WaveEventAction | null = null): Promise<void> {
  if (action) sendWaveEvent(currentTrack()?.canonicalId, action);
  setWaveButtons(true);
  waveStatus.classList.remove("hidden");
  waveStatus.textContent = "Подбираю трек…";
  try {
    const data = await waveApi.next();
    waveStatus.classList.add("hidden");
    pushTrack(data);
    renderWaveTrack(data);
  } catch (err) {
    waveStatus.textContent = err instanceof Error ? err.message : String(err);
  } finally {
    setWaveButtons(false);
  }
}

function wavePrev(): void {
  const track = prevTrack();
  if (!track) return;
  waveStatus.classList.add("hidden");
  renderWaveTrack(track);
  setWaveButtons(false);
}

export function openWave(): void {
  if (!requireAuth()) return;
  // Новый сеанс волны: сбрасываем историю и сеансовые оценки на сервере.
  startWaveSession();
  showView("wave-view");
  void waveNext();
}

export function initWavePage(): void {
  waveBackBtn.addEventListener("click", () => {
    setWaveActive(false);
    showView("main-view");
  });
  wavePrevBtn.addEventListener("click", wavePrev);
  waveDislikeBtn.addEventListener("click", () => void waveNext("session_dislike"));
  waveNeutralBtn.addEventListener("click", () => void waveNext("session_neutral"));
  waveLikeBtn.addEventListener("click", () => void waveNext("session_like"));

  // Конец трека в волне — нейтральный переход к следующему.
  playerEvents.on("ended", () => {
    if (!isWaveActive()) return;
    void waveNext("session_neutral");
  });
}
