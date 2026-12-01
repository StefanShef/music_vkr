import { showView } from "../../app/router";
import { recommendationApi } from "../../entities/recommendation/api";
import { getCurrentUser } from "../../entities/session/model";
import { trackApi } from "../../entities/track/api";
import { renderTrackCards } from "../../entities/track/ui/track-card";
import type { SearchHandlers } from "../../features/search/model";
import { initShakeButton } from "../../features/shake-recs/model";
import type { Track } from "../../shared/api/types";
import { navBus } from "../../shared/lib/nav";
import { selectTrack } from "../../widgets/player";

/**
 * Главная: чарт Deezer, популярное с MusicBrainz, поиск и рекомендации.
 */

const grid = document.getElementById("grid") as HTMLElement;
const chartGrid = document.getElementById("chart-grid") as HTMLElement;
const statusEl = document.getElementById("status") as HTMLElement;
const searchTitle = document.getElementById("search-title") as HTMLElement;
const searchGrid = document.getElementById("search-grid") as HTMLElement;
const recsTitle = document.getElementById("recs-title") as HTMLElement;
const recsHead = document.getElementById("recs-head") as HTMLElement;
const recsShakeBtn = document.getElementById(
  "recs-shake-btn",
) as HTMLButtonElement;
const recsGrid = document.getElementById("recs-grid") as HTMLElement;

const cardCallbacks = {
  onSelect: (track: Track) => selectTrack(track),
  onArtistClick: (name: string) => navBus.emit("open-artist", { name }),
};

/** Чарт и MusicBrainz грузим параллельно — это независимые API. */
export async function loadTracks(): Promise<void> {
  const [chartRes, tracksRes] = await Promise.allSettled([
    trackApi.getChart(),
    trackApi.getTracks(),
  ]);

  statusEl.classList.add("hidden");

  if (chartRes.status === "fulfilled") {
    renderTrackCards(chartGrid, chartRes.value, cardCallbacks);
  }
  if (tracksRes.status === "fulfilled") {
    renderTrackCards(grid, tracksRes.value, cardCallbacks);
  }
  if (chartRes.status === "rejected" && tracksRes.status === "rejected") {
    statusEl.classList.remove("hidden");
    statusEl.textContent = "Ошибка загрузки треков";
  }
}

function renderRecs(tracks: Track[]): void {
  if (tracks.length === 0) {
    recsGrid.innerHTML = `<div class="status">Лайкайте треки — и здесь появятся рекомендации</div>`;
  } else {
    renderTrackCards(recsGrid, tracks, cardCallbacks);
  }
}

/** Рекомендации только для авторизованных; без пользователя секция скрыта. */
export async function loadRecommendations(): Promise<void> {
  if (!getCurrentUser()) {
    recsHead.classList.add("hidden");
    recsTitle.classList.add("hidden");
    recsGrid.innerHTML = "";
    return;
  }
  recsHead.classList.remove("hidden");
  recsTitle.classList.remove("hidden");
  recsTitle.textContent = "Рекомендации для вас";
  recsGrid.innerHTML = `<div class="status">Подбираю…</div>`;
  try {
    renderRecs(await recommendationApi.get());
  } catch (err) {
    recsGrid.innerHTML = `<div class="status">Рекомендации: ${err instanceof Error ? err.message : String(err)}</div>`;
  }
}

/** Обработчики поиска для шапки: рендер результатов — зона главной. */
export function getSearchHandlers(): SearchHandlers {
  return {
    onStart: (q) => {
      searchTitle.classList.remove("hidden");
      searchTitle.textContent = `Результаты поиска: «${q}»`;
      searchGrid.innerHTML = `<div class="status">Ищу…</div>`;
    },
    onResults: (_q, tracks) => {
      if (tracks.length === 0) {
        searchGrid.innerHTML = `<div class="status">Ничего не найдено</div>`;
      } else {
        renderTrackCards(searchGrid, tracks, cardCallbacks);
      }
    },
    onError: (message) => {
      searchGrid.innerHTML = `<div class="status">Ошибка поиска: ${message}</div>`;
    },
    // Клик по конкретной подсказке — сразу играем трек, без полного поиска.
    onPick: (track) => selectTrack(track),
  };
}

export function initMainPage(): void {
  initShakeButton(recsShakeBtn, renderRecs, (message) => {
    recsGrid.innerHTML = `<div class="status">Ошибка: ${message}</div>`;
  });
  navBus.on("recs:reload", () => void loadRecommendations());
  showView("main-view");
}
