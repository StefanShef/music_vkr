// frontend/src/pages/room/index.ts
import { showView } from "../../app/router";
import { roomApi } from "../../entities/room/api";
import { formatGameTime } from "../../shared/lib/format";
import { navBus } from "../../shared/lib/nav";
import { renderSongResults } from "../../shared/ui/song-results";
import { openRooms } from "../rooms/index";

/** Страница комнаты: мета, таблица лидеров, мой разбор и кнопка «Играть». */

const roomBackBtn = document.getElementById(
  "room-back-btn",
) as HTMLButtonElement;
const roomNameEl = document.getElementById("room-name") as HTMLElement;
const roomMetaEl = document.getElementById("room-meta") as HTMLElement;
const roomStatus = document.getElementById("room-status") as HTMLElement;
const playRoomBtn = document.getElementById(
  "play-room-btn",
) as HTMLButtonElement;
const leaderboardTitle = document.getElementById(
  "leaderboard-title",
) as HTMLElement;
const leaderboardEl = document.getElementById("leaderboard") as HTMLElement;
const myResultTitle = document.getElementById(
  "my-result-title",
) as HTMLElement;
const myResultEl = document.getElementById("my-result") as HTMLElement;

function formatTracksCount(count: number): string {
  const n = Math.abs(count) % 100;
  const n1 = n % 10;
  if (n > 10 && n < 20) return `${count} треков`;
  if (n1 > 1 && n1 < 5) return `${count} трека`;
  if (n1 === 1) return `${count} трек`;
  return `${count} треков`;
}

export async function openRoom(id: number): Promise<void> {
  navBus.emit("game:stop", undefined); // если играли — останавливаем
  showView("room-view");
  roomNameEl.textContent = "…";
  roomMetaEl.textContent = "";
  leaderboardEl.innerHTML = "";
  leaderboardTitle.classList.add("hidden");
  myResultEl.innerHTML = "";
  myResultTitle.classList.add("hidden");
  // Сам контейнер тоже прячем: у него есть фон/скругления в CSS, и пустой
  // он рисуется как пустая плашка (например, у пользователя без результатов).
  myResultEl.classList.add("hidden");
  roomStatus.classList.remove("hidden");
  roomStatus.textContent = "Загружаю комнату…";
  try {
    const room = await roomApi.get(id);
    roomStatus.classList.add("hidden");
    roomNameEl.textContent = room.name;
    roomMetaEl.textContent = `${room.ownerName} · ${formatTracksCount(room.tracks.length)}`;
    leaderboardTitle.classList.remove("hidden");
    for (const [i, r] of room.leaderboard.entries()) {
      const row = document.createElement("div");
      row.className = "lb-row";
      const dots =
        `<span class="dot dot-green"></span>`.repeat(r.guessed) +
        `<span class="dot dot-red"></span>`.repeat(r.missed);
      row.innerHTML = `<span class="lb-rank">${i + 1}</span><span class="lb-name">${r.name}</span><span class="lb-dots">${dots}</span><span class="lb-time">${formatGameTime(r.durationMs)}</span>`;
      leaderboardEl.appendChild(row);
    }
    if (room.leaderboard.length === 0) {
      leaderboardEl.innerHTML = `<div class="status">Пока никто не играл</div>`;
    }
    // Поэтапный разбор моего лучшего прохождения (время на каждую песню).
    if (room.myResult?.details && room.myResult.details.length > 0) {
      myResultTitle.classList.remove("hidden");
      myResultEl.classList.remove("hidden");
      renderSongResults(myResultEl, room.myResult.details);
    }
    playRoomBtn.onclick = () => navBus.emit("game:start", room);
  } catch (err) {
    roomStatus.textContent = `Ошибка: ${err instanceof Error ? err.message : String(err)}`;
  }
}

export function initRoomPage(): void {
  // Не просто showView: список комнат должен перезагрузиться, иначе
  // созданная/изменённая комната не появится до перезагрузки страницы.
  roomBackBtn.addEventListener("click", () => void openRooms());
}