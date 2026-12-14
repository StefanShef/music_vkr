// frontend/src/features/add-to-playlist/model.ts
import { playlistApi } from "../../entities/playlist/api";
import type { Track } from "../../shared/api/types";
import { navBus } from "../../shared/lib/nav";
import { promptDialog } from "../../shared/ui/dialog";

/**
 * Меню «+» в панели плеера: список плейлистов + «Новый плейлист».
 * Колбэк onDone(message) — строка состояния в панели.
 */

export interface PlaylistMenuDeps {
  menu: HTMLElement;
  isAuthorized: () => boolean;
  onNeedAuth: () => void;
  onDone: (message: string) => void;
  getTrack: () => Track | null;
}

export function initPlaylistMenu(deps: PlaylistMenuDeps): {
  toggle: () => void;
  hide: () => void;
} {
  const { menu } = deps;

  const hide = () => menu.classList.add("hidden");

  const addTo = async (playlistId: number, name: string) => {
    hide();
    const track = deps.getTrack();
    if (!track) return;
    try {
      await playlistApi.addTrack(playlistId, track);
      deps.onDone(`Добавлено в «${name}»`);
      // Страница плейлистов подписана на это событие и перезагрузит
      // список, если открыта — счётчик треков обновится без перезахода.
      navBus.emit("playlists:changed", undefined);
    } catch {
      deps.onDone("Не удалось добавить в плейлист");
    }
  };

  const createFlow = async (): Promise<{ id: number; name: string } | null> => {
    const name = await promptDialog("Название плейлиста:", "", "Создать");
    if (!name) return null;
    try {
      const pl = await playlistApi.create(name);
      return { id: pl.id, name: pl.name };
    } catch {
      deps.onDone("Не удалось создать плейлист");
      return null;
    }
  };

  const open = async () => {
    // Меню живёт в конце <body> (position: fixed), поэтому нижний отступ
    // считаем от высоты панели: развёрнутая ~320px, свёрнутая ~92px.
    const panelEl = document.getElementById("panel");
    menu.style.bottom = `${(panelEl?.offsetHeight ?? 320) + 8}px`;
    menu.innerHTML = `<div class="status">…</div>`;
    menu.classList.remove("hidden");
    try {
      const playlists = await playlistApi.list();
      menu.innerHTML = "";
      // Показываем только плейлисты, куда есть право добавления.
      for (const pl of playlists.filter((p) => p.canAdd !== false)) {
        const item = document.createElement("button");
        item.className = "playlist-menu-item";
        item.textContent =
          pl.isOwner === false ? `${pl.name} · ${pl.ownerName}` : pl.name;
        item.addEventListener("click", () => void addTo(pl.id, pl.name));
        menu.appendChild(item);
      }
      const newItem = document.createElement("button");
      newItem.className = "playlist-menu-item playlist-menu-new";
      newItem.textContent = "+ Новый плейлист";
      newItem.addEventListener("click", async () => {
        try {
          const pl = await createFlow();
          if (pl) await addTo(pl.id, pl.name);
        } catch (err) {
          deps.onDone(
            `Ошибка: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      });
      menu.appendChild(newItem);
    } catch (err) {
      menu.innerHTML = `<div class="status">Ошибка: ${err instanceof Error ? err.message : String(err)}</div>`;
    }
  };

  const toggle = () => {
    if (!deps.getTrack()) return;
    if (!deps.isAuthorized()) {
      deps.onNeedAuth();
      return;
    }
    if (menu.classList.contains("hidden")) void open();
    else hide();
  };

  return { toggle, hide };
}

/** Общий флоу создания плейлиста (используется и на странице плейлистов). */
export async function createPlaylistFlow(): Promise<{ id: number } | null> {
  const name = await promptDialog("Название плейлиста:", "", "Создать");
  if (!name) return null;
  try {
    return await playlistApi.create(name);
  } catch {
    console.error("Не удалось создать плейлист");
    return null;
  }
}