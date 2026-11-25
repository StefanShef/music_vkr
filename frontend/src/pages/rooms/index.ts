import { showView } from "../../app/router";
import { playlistApi } from "../../entities/playlist/api";
import { roomApi } from "../../entities/room/api";
import { requireAuth } from "../../features/auth/model";
import type { RoomSummary } from "../../shared/api/types";
import { navBus } from "../../shared/lib/nav";

/** Страница комнат «Угадай мелодию»: создание, свои и комнаты друзей. */

const roomsBackBtn = document.getElementById(
  "rooms-back-btn",
) as HTMLButtonElement;
const roomNameInput = document.getElementById(
  "room-name-input",
) as HTMLInputElement;
const roomPlaylistSelect = document.getElementById(
  "room-playlist-select",
) as HTMLSelectElement;
const roomCreateBtn = document.getElementById(
  "room-create-btn",
) as HTMLButtonElement;
const roomCreateError = document.getElementById(
  "room-create-error",
) as HTMLElement;
const roomsStatus = document.getElementById("rooms-status") as HTMLElement;
const myRoomsTitle = document.getElementById("my-rooms-title") as HTMLElement;
const myRoomsList = document.getElementById("my-rooms-list") as HTMLElement;
const friendRoomsTitle = document.getElementById(
  "friend-rooms-title",
) as HTMLElement;
const friendRoomsList = document.getElementById(
  "friend-rooms-list",
) as HTMLElement;

function renderRoomRows(
  container: HTMLElement,
  rooms: RoomSummary[],
  mine: boolean,
): void {
  container.innerHTML = "";
  for (const room of rooms) {
    const row = document.createElement("div");
    row.className = "playlist-row";
    const owner = mine ? "" : ` · ${room.ownerName}`;
    row.innerHTML = `<span class="playlist-name">${room.name}</span><span class="playlist-count">${room.playlistName} · ${room.trackCount} треков${owner}</span>`;
    row.addEventListener("click", () =>
      navBus.emit("open-room", { id: room.id }),
    );
    if (mine) {
      const share = document.createElement("button");
      share.className = `share-btn room-share${room.isPublic ? " shared" : ""}`;
      share.textContent = room.isPublic ? "Публичная ✓" : "Поделиться";
      share.addEventListener("click", async (e) => {
        e.stopPropagation();
        if (room.isPublic) return;
        await roomApi.setPublic(room.id, true).catch(() => {});
        share.textContent = "Публичная ✓";
        share.classList.add("shared");
        room.isPublic = true;
      });
      const del = document.createElement("button");
      del.className = "playlist-del";
      del.textContent = "✕";
      del.title = "Удалить комнату";
      del.addEventListener("click", async (e) => {
        e.stopPropagation();
        if (!confirm(`Удалить комнату «${room.name}»?`)) return;
        await roomApi.remove(room.id).catch(() => {});
        void openRooms();
      });
      row.append(share, del);
    }
    container.appendChild(row);
  }
}

export async function openRooms(): Promise<void> {
  if (!requireAuth()) return;
  showView("rooms-view");
  roomCreateError.classList.add("hidden");
  roomsStatus.classList.remove("hidden");
  roomsStatus.textContent = "Загружаю…";
  myRoomsTitle.classList.add("hidden");
  friendRoomsTitle.classList.add("hidden");
  myRoomsList.innerHTML = "";
  friendRoomsList.innerHTML = "";

  // Плейлисты для выбора при создании.
  const playlists = await playlistApi.list().catch(() => []);
  roomPlaylistSelect.innerHTML = "";
  for (const pl of playlists) {
    const opt = document.createElement("option");
    opt.value = String(pl.id);
    opt.textContent = `${pl.name} (${pl.trackCount})`;
    roomPlaylistSelect.appendChild(opt);
  }

  try {
    const { mine, friends } = await roomApi.list();
    roomsStatus.classList.add("hidden");
    if (mine.length > 0) {
      myRoomsTitle.classList.remove("hidden");
      renderRoomRows(myRoomsList, mine, true);
    }
    if (friends.length > 0) {
      friendRoomsTitle.classList.remove("hidden");
      renderRoomRows(friendRoomsList, friends, false);
    }
    if (mine.length === 0 && friends.length === 0) {
      roomsStatus.classList.remove("hidden");
      roomsStatus.textContent = "Пока нет комнат — создайте первую";
    }
  } catch (err) {
    roomsStatus.textContent = `Ошибка загрузки: ${err instanceof Error ? err.message : String(err)}`;
  }
}

export function initRoomsPage(): void {
  roomsBackBtn.addEventListener("click", () => showView("main-view"));
  roomCreateBtn.addEventListener("click", async () => {
    const name = roomNameInput.value.trim();
    const playlistId = Number(roomPlaylistSelect.value);
    roomCreateError.classList.add("hidden");
    if (!name || !playlistId) {
      roomCreateError.textContent = "Введите название и выберите плейлист";
      roomCreateError.classList.remove("hidden");
      return;
    }
    roomCreateBtn.disabled = true;
    try {
      const { id } = await roomApi.create(name, playlistId);
      roomNameInput.value = "";
      navBus.emit("open-room", { id });
    } catch (err) {
      roomCreateError.textContent = err instanceof Error ? err.message : String(err);
      roomCreateError.classList.remove("hidden");
    } finally {
      roomCreateBtn.disabled = false;
    }
  });
}
