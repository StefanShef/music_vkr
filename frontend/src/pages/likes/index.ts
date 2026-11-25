import { showView } from "../../app/router";
import { renderTrackCards } from "../../entities/track/ui/track-card";
import { userApi } from "../../entities/user/api";
import { requireAuth } from "../../features/auth/model";
import type { Track } from "../../shared/api/types";
import { navBus } from "../../shared/lib/nav";
import { selectTrack } from "../../widgets/player";

/** Страница «Мне нравится»: сетка лайкнутых треков. */

const likesBackBtn = document.getElementById(
  "likes-back-btn",
) as HTMLButtonElement;
const likesStatus = document.getElementById("likes-status") as HTMLElement;
const likesGrid = document.getElementById("likes-grid") as HTMLElement;

const cardCallbacks = {
  onSelect: (track: Track) => selectTrack(track),
  onArtistClick: (name: string) => navBus.emit("open-artist", { name }),
};

export async function openLikes(): Promise<void> {
  if (!requireAuth()) return;
  showView("likes-view");
  likesGrid.innerHTML = "";
  likesStatus.classList.remove("hidden");
  likesStatus.textContent = "Загружаю…";
  try {
    const rows = await userApi.getLikes();
    likesStatus.classList.add("hidden");
    if (rows.length === 0) {
      likesStatus.classList.remove("hidden");
      likesStatus.textContent = "Пока пусто — лайкайте треки ♡";
    } else {
      renderTrackCards(
        likesGrid,
        rows.map((row) => row.track),
        cardCallbacks,
      );
    }
  } catch (err) {
    likesStatus.textContent = `Ошибка загрузки: ${err instanceof Error ? err.message : String(err)}`;
  }
}

export function initLikesPage(): void {
  likesBackBtn.addEventListener("click", () => showView("main-view"));
}
