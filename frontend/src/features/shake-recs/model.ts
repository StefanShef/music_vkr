// frontend/src/features/shake-recs/model.ts
import { recommendationApi } from "../../entities/recommendation/api";
import type { Track } from "../../shared/api/types";

/** «Встряхнуть рекомендации»: онлайн-пересчёт, каждый раз новый микс. */

/** Иконка кубика (вместо эмодзи) — вынесена в константу. */
const ICON_DICE = `<svg class="shake-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="12" height="12" x="2" y="10" rx="2" ry="2"/><path d="m17.92 14 3.5-3.5a2.24 2.24 0 0 0 0-3l-5-4.92a2.24 2.24 0 0 0-3 0L10 6"/><path d="M6 18h.01"/><path d="M10 14h.01"/><path d="M15 6h.01"/><path d="M18 9h.01"/></svg>`;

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
      // innerHTML (не textContent) — иначе SVG-иконку вытеснит текст.
      btn.innerHTML = `Встряхнуть ${ICON_DICE}`;
    }
  });
}