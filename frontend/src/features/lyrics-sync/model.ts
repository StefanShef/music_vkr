import type { LyricLine } from "../../shared/lib/lrc";

/**
 * Синхронизация текста: автоматический сдвиг по разнице длительностей
 * (LRCLIB ↔ YouTube) + ручная подстройка, запоминаемая per трек.
 */

let refDuration: number | null = null;
let autoOffset = 0; // сдвиг по разнице длительностей
let manualOffset = 0; // ручная подстройка (кнопки −/+)
let storageKey: string | null = null;

export function resetSync(trackArtist: string, trackTitle: string): void {
  refDuration = null;
  autoOffset = 0;
  storageKey = `syncOffset:${trackArtist} - ${trackTitle}`;
  manualOffset = Number(localStorage.getItem(storageKey)) || 0;
}

export function setRefDuration(value: number | null): void {
  refDuration = value;
}

/** Вызывается по loadedmetadata: корректируем только правдоподобный
 *  сдвиг (до 15 с), иначе считаем нулевым. */
export function computeAutoOffset(audioDuration: number): void {
  if (refDuration && Number.isFinite(audioDuration)) {
    const diff = audioDuration - refDuration;
    autoOffset = Math.abs(diff) <= 15 ? diff : 0;
  }
}

export function adjustManualOffset(delta: number): void {
  manualOffset = Math.round((manualOffset + delta) * 10) / 10;
  if (storageKey) {
    localStorage.setItem(storageKey, String(manualOffset));
  }
}

export function totalOffset(): number {
  return autoOffset + manualOffset;
}

/** Индекс активной строки для текущего времени (или -1). */
export function activeLineIndex(lines: LyricLine[], currentTime: number): number {
  const t = currentTime - totalOffset();
  let active = -1;
  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i].time <= t) active = i;
    else break;
  }
  return active;
}
