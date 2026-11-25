import { trackApi } from "../../entities/track/api";
import type { Track } from "../../shared/api/types";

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
      deps.setState("Сохранено в «Скачанное»");
      setTimeout(() => deps.setState(prevState), 3000);
    } catch (err) {
      deps.setState(`Скачивание: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      btn.disabled = false;
    }
  });
}
