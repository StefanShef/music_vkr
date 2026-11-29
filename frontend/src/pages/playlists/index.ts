import { showView } from "../../app/router";
import { playlistApi } from "../../entities/playlist/api";
import { requireAuth } from "../../features/auth/model";
import { createPlaylistFlow } from "../../features/add-to-playlist/model";
import { navBus } from "../../shared/lib/nav";

/** Страница «Плейлисты»: список, создание и удаление. */

const playlistsBackBtn = document.getElementById(
  "playlists-back-btn",
) as HTMLButtonElement;
const playlistsStatus = document.getElementById(
  "playlists-status",
) as HTMLElement;
const playlistsList = document.getElementById("playlists-list") as HTMLElement;
const newPlaylistBtn = document.getElementById(
  "new-playlist-btn",
) as HTMLButtonElement;

export async function openPlaylists(): Promise<void> {
  if (!requireAuth()) return;
  showView("playlists-view");
  playlistsStatus.classList.remove("hidden");
  playlistsStatus.textContent = "Загружаю…";
  playlistsList.innerHTML = "";
  try {
    const rows = await playlistApi.list();
    if (rows.length === 0) {
      playlistsStatus.textContent = "Плейлистов пока нет";
      return;
    }
    playlistsStatus.classList.add("hidden");
    for (const pl of rows) {
      const row = document.createElement("div");
      row.className = "playlist-row";
      const meta = pl.isOwner === false
        ? `${pl.trackCount} треков · от ${pl.ownerName}`
        : `${pl.trackCount} треков${pl.isPublic ? " · публичный" : ""}`;
      row.innerHTML = `<span class="playlist-name">${pl.name}</span><span class="playlist-count">${meta}</span>`;
      row.addEventListener("click", () =>
        navBus.emit("open-playlist", { id: pl.id }),
      );
      // Удалить плейлист может только владелец.
      if (pl.isOwner !== false) {
        const del = document.createElement("button");
        del.className = "playlist-del";
        del.textContent = "✕";
        del.title = "Удалить плейлист";
        del.addEventListener("click", async (e) => {
          e.stopPropagation();
          if (!confirm(`Удалить плейлист «${pl.name}»?`)) return;
          await playlistApi.remove(pl.id).catch(() => {});
          void openPlaylists();
        });
        row.appendChild(del);
      }
      playlistsList.appendChild(row);
    }
  } catch (err) {
    playlistsStatus.textContent = `Ошибка: ${err instanceof Error ? err.message : String(err)}`;
  }
}

export function initPlaylistsPage(): void {
  playlistsBackBtn.addEventListener("click", () => showView("main-view"));
  newPlaylistBtn.addEventListener("click", async () => {
    const pl = await createPlaylistFlow();
    if (pl) void openPlaylists();
  });
  // Скачан трек → плейлист «Скачанное» пополнился; если страница открыта —
  // перезагружаем список (SPA сама не следит за такими изменениями).
  navBus.on("playlists:changed", () => {
    const view = document.getElementById("playlists-view");
    if (view && !view.classList.contains("hidden")) void openPlaylists();
  });
}
