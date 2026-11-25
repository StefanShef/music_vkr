import { waveApi } from "../../entities/wave/api";
import type { WaveEventAction } from "../../entities/wave/api";
import type { Track } from "../../shared/api/types";

/**
 * Сеанс «Моей волны»: флаг активности, история треков сеанса
 * (для кнопки «Назад») и отправка сеансовых оценок.
 * Персистентного состояния нет — сеанс сбрасывается при открытии волны.
 */

let waveActive = false;
let history: Track[] = [];
let index = -1;

export function isWaveActive(): boolean {
  return waveActive;
}

export function setWaveActive(value: boolean): void {
  waveActive = value;
}

/** Новый сеанс: сброс истории и серверных оценок. */
export function startWaveSession(): void {
  waveActive = true;
  history = [];
  index = -1;
  waveApi.resetSession().catch(() => {});
}

export function currentIndex(): number {
  return index;
}

export function pushTrack(track: Track): void {
  // Если ходили «Назад», хвост истории обрезаем — дальше новая ветка.
  history = history.slice(0, index + 1);
  history.push(track);
  index = history.length - 1;
}

export function canGoPrev(): boolean {
  return index > 0;
}

export function prevTrack(): Track | null {
  if (index <= 0) return null;
  index -= 1;
  return history[index];
}

export function currentTrack(): Track | null {
  return index >= 0 ? history[index] : null;
}

/** Оценка уходящего трека; молча игнорирует отсутствие canonicalId. */
export function sendWaveEvent(canonicalId: string | undefined, action: WaveEventAction): void {
  if (!canonicalId) return;
  waveApi.event(canonicalId, action).catch(() => {});
}
