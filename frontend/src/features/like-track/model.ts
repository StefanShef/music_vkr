import { getCurrentUser } from "../../entities/session/model";
import { trackApi } from "../../entities/track/api";
import { userApi } from "../../entities/user/api";
import { trackKey } from "../../shared/lib/track-key";
import type { Track } from "../../shared/api/types";

/** Лайкнутые trackId + переключение лайка (оптимистично, с откатом). */

let likedIds = new Set<string>();

export function isLiked(track: Track): boolean {
  return likedIds.has(trackKey(track));
}

export function resetLikedIds(): void {
  likedIds = new Set();
}

export async function loadLikedIds(): Promise<void> {
  likedIds = new Set();
  if (getCurrentUser()) {
    try {
      const rows = await userApi.getLikes();
      likedIds = new Set(rows.map((row) => row.trackId));
    } catch {
      /* нет БД — лайков нет */
    }
  }
}

/**
 * Переключает лайк. Возвращает новое состояние или null,
 * если пользователь не авторизован (действие не выполнено).
 */
export async function toggleLike(track: Track): Promise<boolean | null> {
  if (!getCurrentUser()) return null;
  const id = trackKey(track);
  const liked = likedIds.has(id);
  // Оптимистично переключаем; при ошибке откатываем.
  if (liked) likedIds.delete(id);
  else likedIds.add(id);
  try {
    if (liked) await trackApi.unlike(id);
    else await trackApi.like(track);
    return !liked;
  } catch {
    if (liked) likedIds.add(id);
    else likedIds.delete(id);
    return liked;
  }
}
