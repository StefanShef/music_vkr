import { trackApi } from "../../entities/track/api";
import type { SuggestItem } from "../../shared/api/types";

/**
 * Подсказки в поле угадывания игры — тот же API, что у основного поиска.
 * Выбор подсказки сразу считается попыткой: onPick(item).
 */
export function initGameSuggest(
  input: HTMLInputElement,
  suggestBox: HTMLElement,
  onPick: (item: SuggestItem) => void,
): { hide: () => void } {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let seq = 0;

  const hide = () => {
    suggestBox.classList.add("hidden");
    suggestBox.innerHTML = "";
  };

  input.addEventListener("input", () => {
    if (timer) clearTimeout(timer);
    const q = input.value.trim();
    if (q.length < 2) {
      hide();
      return;
    }
    timer = setTimeout(async () => {
      const current = ++seq;
      try {
        const items = await trackApi.suggest(q);
        if (current !== seq || document.activeElement !== input) return;
        suggestBox.innerHTML = "";
        if (items.length === 0) {
          hide();
          return;
        }
        for (const item of items) {
          const el = document.createElement("div");
          el.className = "suggest-item";
          el.textContent = `${item.title} — ${item.artist}`;
          el.addEventListener("mousedown", () => onPick(item));
          suggestBox.appendChild(el);
        }
        suggestBox.classList.remove("hidden");
      } catch {
        /* подсказки опциональны */
      }
    }, 300);
  });

  input.addEventListener("blur", () => setTimeout(hide, 150));

  return { hide };
}
