import type { Track } from "../../shared/api/types";
import { Bus } from "../../shared/lib/bus";

/**
 * Очередь воспроизведения плеера: список треков контекста, из которого
 * запущен трек (наш плейлист, альбом, треки исполнителя), и режим
 * воспроизведения: выкл → один трек → перемешка → повтор всего (цикл
 * переключается одной кнопкой в панели).
 * Очередь задаёт страница при вызове selectTrack; для треков без явного
 * контекста (поиск, чарт) плеер лениво подгружает треки исполнителя.
 */

export const queueEvents = new Bus<{ changed: void }>();

/** Режимы воспроизведения (цикл одной кнопки). */
export type PlayMode = "off" | "one" | "shuffle" | "all";
const MODE_CYCLE: PlayMode[] = ["off", "one", "shuffle", "all"];

let queue: Track[] = [];
let index = -1;
let label = "";
let mode: PlayMode = "off";
/** История позиций в режиме перемешивания — для кнопки «назад». */
let shuffleHistory: number[] = [];

export function setQueue(
  tracks: Track[],
  startIndex: number,
  name: string,
): void {
  queue = tracks;
  index = startIndex;
  label = name;
  shuffleHistory = [];
  queueEvents.emit("changed", undefined);
}

export function clearQueue(): void {
  queue = [];
  index = -1;
  label = "";
  shuffleHistory = [];
  queueEvents.emit("changed", undefined);
}

export function queueLabel(): string {
  return label;
}

export function currentQueueIndex(): number {
  return index;
}

export function hasPrev(): boolean {
  return mode === "shuffle" ? shuffleHistory.length > 0 : index > 0;
}

export function hasNext(): boolean {
  if (queue.length === 0) return false;
  if (mode === "shuffle") return queue.length > 1;
  // «Повтор всего»: после последнего трека начинаем очередь заново.
  return index < queue.length - 1 || mode === "all";
}

/** Переход на позицию очереди; возвращает трек или null за границами. */
export function moveTo(i: number): Track | null {
  if (i < 0 || i >= queue.length) return null;
  index = i;
  queueEvents.emit("changed", undefined);
  return queue[i];
}

/** Следующий трек: в перемешивании — случайный, в «повтор всего» — по кругу. */
export function moveNext(): Track | null {
  if (queue.length === 0) return null;
  if (mode === "shuffle") {
    if (queue.length < 2) return null;
    shuffleHistory.push(index);
    let next = index;
    while (next === index) {
      next = Math.floor(Math.random() * queue.length);
    }
    return moveTo(next);
  }
  if (index >= queue.length - 1) {
    return mode === "all" ? moveTo(0) : null;
  }
  return moveTo(index + 1);
}

/** Предыдущий трек: в режиме перемешивания — по истории прослушанных. */
export function movePrev(): Track | null {
  if (queue.length === 0) return null;
  if (mode === "shuffle") {
    const prev = shuffleHistory.pop();
    return prev != null ? moveTo(prev) : null;
  }
  return moveTo(index - 1);
}

export function getMode(): PlayMode {
  return mode;
}

/** Цикл режима одной кнопкой: выкл → один трек → перемешка → повтор всего. */
export function cycleMode(): PlayMode {
  mode = MODE_CYCLE[(MODE_CYCLE.indexOf(mode) + 1) % MODE_CYCLE.length];
  queueEvents.emit("changed", undefined);
  return mode;
}

/** Нормализация названия для сопоставления трека с очередью исполнителя. */
export function normTitle(s: string): string {
  return (s || "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}
