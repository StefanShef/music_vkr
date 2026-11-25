import { recommendationApi } from "../../entities/recommendation/api";
import type { Track } from "../../shared/api/types";

/** «Встряхнуть рекомендации»: онлайн-пересчёт, каждый раз новый микс. */

export function initShakeButton(
  btn: HTMLButtonElement,
  onShaken: (tracks: Track[]) => void,
  onError: (message: string) => void,
): void {
  btn.addEventListener("click", async () => {
    btn.disabled = true;
    btn.textContent = "Встряхиваю…";
    try {
      const tracks = await recommendationApi.shake();
      onShaken(tracks);
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      btn.disabled = false;
      btn.textContent = "Встряхнуть 🎲";
    }
  });
}
