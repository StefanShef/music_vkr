// frontend/src/pages/playlists/index.ts
import { showView } from "../../app/router";
import { playlistApi } from "../../entities/playlist/api";
import { requireAuth } from "../../features/auth/model";
import { createPlaylistFlow } from "../../features/add-to-playlist/model";
import { navBus } from "../../shared/lib/nav";
import { confirmDialog } from "../../shared/ui/dialog";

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

const ICON_CLOSE = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>`;

function formatTracksCount(count: number): string {
  const n = Math.abs(count) % 100;
  const n1 = n % 10;
  if (n > 10 && n < 20) return `${count} треков`;
  if (n1 > 1 && n1 < 5) return `${count} трека`;
  if (n1 === 1) return `${count} трек`;
  return `${count} треков`;
}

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
      const tracksLabel = formatTracksCount(pl.trackCount);
      const meta = pl.isOwner === false
        ? `${tracksLabel} · от ${pl.ownerName}`
        : `${tracksLabel}${pl.isPublic ? " · публичный" : ""}`;
      row.innerHTML = `<span class="playlist-name">${pl.name}</span><span class="playlist-count">${meta}</span>`;
      row.addEventListener("click", () =>
        navBus.emit("open-playlist", { id: pl.id }),
      );
      // Удалить плейлист может только владелец.
      if (pl.isOwner !== false) {
        const del = document.createElement("button");
        del.className = "playlist-del";
        del.innerHTML = ICON_CLOSE;
        del.title = "Удалить плейлист";
        del.addEventListener("click", async (e) => {
          e.stopPropagation();
          if (!(await confirmDialog(`Удалить плейлист «${pl.name}»?`))) return;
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