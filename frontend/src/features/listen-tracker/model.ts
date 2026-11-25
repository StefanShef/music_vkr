import { getCurrentUser } from "../../entities/session/model";
import { trackApi } from "../../entities/track/api";
import type { Track } from "../../shared/api/types";

/**
 * Учёт прослушивания: накапливаем реально проигранные секунды по timeupdate;
 * скачки (перемотка) не засчитываем. Отправляем каждые 30с и при паузе/конце.
 */

let listenedSec = 0;

/** Возвращает накопленные секунды с прошлого timeupdate (или 0 при перемотке). */
export function tickTimeupdate(prevTime: number | null, currentTime: number): number {
  if (prevTime == null) return 0;
  const delta = currentTime - prevTime;
  if (delta > 0 && delta <= 2) listenedSec += delta; // иначе перемотка
  return listenedSec;
}

export function shouldFlush(): boolean {
  return listenedSec >= 30;
}

/** Сброс накопленного (смена трека). */
export function resetTracker(): void {
  listenedSec = 0;
}

/** Досчитать и отправить прослушивание текущего трека (если есть что). */
export async function flushListen(track: Track | null): Promise<void> {
  if (!getCurrentUser() || !track || listenedSec < 1) {
    listenedSec = 0;
    return;
  }
  const seconds = Math.min(600, Math.round(listenedSec));
  listenedSec = 0;
  try {
    await trackApi.postListen(track, seconds);
  } catch {
    listenedSec += seconds; // сеть упала — вернём в счётчик
  }
}
