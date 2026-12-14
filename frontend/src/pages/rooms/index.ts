// frontend/src/pages/rooms/index.ts
import { showView } from "../../app/router";
import { playlistApi } from "../../entities/playlist/api";
import { roomApi } from "../../entities/room/api";
import { requireAuth } from "../../features/auth/model";
import type { RoomSummary } from "../../shared/api/types";
import { navBus } from "../../shared/lib/nav";
import { confirmDialog } from "../../shared/ui/dialog";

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

const ICON_CLOSE = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>`;
const ICON_SHARE = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><path d="m8.59 13.51 6.83 3.98"/><path d="m15.41 6.51-6.82 3.98"/></svg>`;
const ICON_PUBLIC = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20"/><path d="M2 12h20"/></svg>`;

function formatTracksCount(count: number): string {
  const n = Math.abs(count) % 100;
  const n1 = n % 10;
  if (n > 10 && n < 20) return `${count} треков`;
  if (n1 > 1 && n1 < 5) return `${count} трека`;
  if (n1 === 1) return `${count} трек`;
  return `${count} треков`;
}

function updateRoomShareBtn(btn: HTMLButtonElement, isPublic: boolean): void {
  btn.classList.toggle("shared", isPublic);
  btn.innerHTML = isPublic
    ? `${ICON_PUBLIC}<span>Публичная</span>`
    : `${ICON_SHARE}<span>Поделиться</span>`;
  btn.title = isPublic
    ? "Нажмите, чтобы сделать комнату приватной"
    : "Открыть комнату для друзей";
}

/** Статичная мини-«волна» для карточки комнаты (детерминированный узор). */
function buildCardWave(container: HTMLElement): void {
  for (let i = 0; i < 18; i += 1) {
    const bar = document.createElement("span");
    bar.className = "wf-bar";
    const h = 14 + Math.round(40 * Math.abs(Math.sin(i * 1.7) * Math.cos(i * 0.6)));
    bar.style.height = `${h}%`;
    container.appendChild(bar);
  }
}

function renderRoomRows(
  container: HTMLElement,
  rooms: RoomSummary[],
  mine: boolean,
): void {
  container.innerHTML = "";
  for (const room of rooms) {
    const card = document.createElement("div");
    card.className = "room-card";
    card.innerHTML = `
      <div class="room-card-top">
        <span class="room-card-badge">Квиз</span>
        ${mine ? "" : `<span class="room-card-owner"></span>`}
      </div>
      <div class="room-card-wave"></div>
      <div class="room-card-title"></div>
      <div class="room-card-meta">${room.playlistName || "Плейлист"} · ${formatTracksCount(room.trackCount)}</div>
      <button class="room-card-play">Играть</button>`;
    card.querySelector(".room-card-title")!.textContent = room.name;
    const ownerEl = card.querySelector(".room-card-owner");
    if (ownerEl) ownerEl.textContent = room.ownerName ?? "";
    buildCardWave(card.querySelector(".room-card-wave") as HTMLElement);
    card.addEventListener("click", () =>
      navBus.emit("open-room", { id: room.id }),
    );
    if (mine) {
      const actions = document.createElement("div");
      actions.className = "room-card-actions";

      const share = document.createElement("button");
      share.className = "share-btn room-share btn-with-icon";
      updateRoomShareBtn(share, Boolean(room.isPublic));
      share.addEventListener("click", async (e) => {
        e.stopPropagation();
        const next = !room.isPublic;
        share.disabled = true;
        try {
          await roomApi.setPublic(room.id, next);
          room.isPublic = next;
          updateRoomShareBtn(share, next);
        } catch {
          // оставляем текущее состояние при ошибке
        } finally {
          share.disabled = false;
        }
      });

      const del = document.createElement("button");
      del.className = "playlist-del";
      del.innerHTML = ICON_CLOSE;
      del.title = "Удалить комнату";
      del.addEventListener("click", async (e) => {
        e.stopPropagation();
        if (!(await confirmDialog(`Удалить комнату «${room.name}»?`))) return;
        await roomApi.remove(room.id).catch(() => {});
        void openRooms();
      });
      actions.append(share, del);
      card.appendChild(actions);
    }
    container.appendChild(card);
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