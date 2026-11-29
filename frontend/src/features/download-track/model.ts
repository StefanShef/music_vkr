import { getCurrentUser } from "../../entities/session/model";
import { trackApi } from "../../entities/track/api";
import { trackKey } from "../../shared/lib/track-key";
import { navBus } from "../../shared/lib/nav";
import type { Track } from "../../shared/api/types";

/** TrackId'ы скачанных треков (плейлист «Скачанное») + кнопка «Скачать». */

let downloadedIds = new Set<string>();

export function isDownloaded(track: Track): boolean {
  return downloadedIds.has(trackKey(track));
}

export function resetDownloadedIds(): void {
  downloadedIds = new Set();
}

export async function loadDownloadedIds(): Promise<void> {
  downloadedIds = new Set();
  if (getCurrentUser()) {
    try {
      const { trackIds } = await trackApi.getDownloads();
      downloadedIds = new Set(trackIds);
    } catch {
      /* нет БД — скачанных нет */
    }
  }
}

/**
 * Кнопка «Скачать»: файл сохраняется на сервере и попадает в плейлист
 * «Скачанное» текущего пользователя.
 */
export function initDownloadButton(
  btn: HTMLButtonElement,
  deps: {
    getTrack: () => Track | null;
    isAuthorized: () => boolean;
    onNeedAuth: () => void;
    setState: (message: string) => void;
    getState: () => string;
    onDownloaded: () => void;
  },
): void {
  btn.addEventListener("click", async () => {
    const track = deps.getTrack();
    if (!track) return;
    if (!deps.isAuthorized()) {
      deps.onNeedAuth();
      return;
    }
    btn.disabled = true;
    const prevState = deps.getState();
    deps.setState("Скачиваю в «Скачанное»…");
    try {
      await trackApi.download(track);
      downloadedIds.add(trackKey(track));
      deps.onDownloaded();
      // Плейлист «Скачанное» пополнился — обновим открытую страницу плейлистов.
      navBus.emit("playlists:changed", undefined);
      deps.setState("Сохранено в «Скачанное»");
      setTimeout(() => deps.setState(prevState), 3000);
    } catch (err) {
      deps.setState(`Скачивание: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      btn.disabled = false;
    }
  });
}
