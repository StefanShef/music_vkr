import { trackApi } from "../../entities/track/api";
import type { SuggestItem, Track } from "../../shared/api/types";

/**
 * Поиск: подсказки при вводе (debounce 300мс, защита от гонки ответов)
 * и запуск полного поиска. Результаты отдаём колбэками — рендерит страница.
 */

export interface SearchHandlers {
  onStart: (query: string) => void;
  onResults: (query: string, tracks: Track[]) => void;
  onError: (message: string) => void;
  /** Клик по конкретной подсказке — сразу играем этот трек, без поиска. */
  onPick: (track: Track) => void;
}

export function initSearch(
  input: HTMLInputElement,
  suggestBox: HTMLElement,
  handlers: SearchHandlers,
): void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let seq = 0; // защита от гонки: поздний ответ не перекроет свежий

  const hideSuggest = () => {
    suggestBox.classList.add("hidden");
    suggestBox.innerHTML = "";
  };

  const renderSuggest = (items: SuggestItem[]) => {
    suggestBox.innerHTML = "";
    if (items.length === 0) {
      hideSuggest();
      return;
    }
    for (const item of items) {
      const el = document.createElement("div");
      el.className = "suggest-item";
      el.textContent = `${item.title} — ${item.artist}`;
      // mousedown, а не click: срабатывает до blur у input.
      // Клик по конкретной подсказке — сразу воспроизводим этот трек.
      el.addEventListener("mousedown", () => {
        input.value = `${item.title} — ${item.artist}`;
        hideSuggest();
        handlers.onPick({
          title: item.title,
          artist: item.artist,
          durationMs: item.durationMs ?? null,
          coverUrl: item.coverUrl ?? null,
        });
      });
      suggestBox.appendChild(el);
    }
    suggestBox.classList.remove("hidden");
  };

  const runSearch = async (q: string) => {
    if (!q) return;
    handlers.onStart(q);
    try {
      const tracks = await trackApi.search(q);
      handlers.onResults(q, tracks);
    } catch (err) {
      handlers.onError(err instanceof Error ? err.message : String(err));
    }
  };

  input.addEventListener("input", () => {
    if (timer) clearTimeout(timer);
    const q = input.value.trim();
    if (q.length < 2) {
      hideSuggest();
      return;
    }
    timer = setTimeout(async () => {
      const current = ++seq;
      try {
        const items = await trackApi.suggest(q);
        if (current === seq && document.activeElement === input) {
          renderSuggest(items);
        }
      } catch {
        /* подсказки опциональны — молча пропускаем */
      }
    }, 300);
  });

  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      hideSuggest();
      void runSearch(input.value.trim());
    } else if (e.key === "Escape") {
      hideSuggest();
    }
  });

  input.addEventListener("blur", () => setTimeout(hideSuggest, 150));
}
