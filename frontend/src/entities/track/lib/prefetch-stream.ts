import { trackKey } from "../../../shared/lib/track-key";
import type { Track } from "../../../shared/api/types";
import { trackApi } from "../api";

/**
 * Прогрев стрима при наведении на карточку/строку трека: сервер за время
 * до клика (~0,5–1 с) успевает найти трек и закэшировать прямой URL,
 * поэтому воспроизведение стартует почти мгновенно.
 * На тач-устройствах срабатывает по pointerdown (до click).
 */

const prefetched = new Set<string>();

export function attachStreamPrefetch(el: HTMLElement, track: Track): void {
  const warm = () => {
    const key = trackKey(track);
    if (prefetched.has(key)) return;
    prefetched.add(key);
    trackApi.prefetchStream(track).catch(() => {
      // Прогрев опционален — ошибки игнорируем, клик всё равно всё сделает.
      prefetched.delete(key);
    });
  };
  el.addEventListener("mouseenter", warm, { once: true });
  el.addEventListener("pointerdown", warm, { once: true });
}
