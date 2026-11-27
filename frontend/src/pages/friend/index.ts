import { showView } from "../../app/router";
import { userApi } from "../../entities/user/api";
import { renderProfileData } from "../../entities/user/ui/profile-data";
import { requireAuth } from "../../features/auth/model";
import { navBus } from "../../shared/lib/nav";

/** Страница друга: его статистика и публичные плейлисты. */

const friendBackBtn = document.getElementById(
  "friend-back-btn",
) as HTMLButtonElement;
const friendChatBtn = document.getElementById(
  "friend-chat-btn",
) as HTMLButtonElement;
const friendNameEl = document.getElementById("friend-name") as HTMLElement;
const friendCodeEl = document.getElementById("friend-code") as HTMLElement;
const friendStatus = document.getElementById("friend-status") as HTMLElement;
const friendStats = document.getElementById("friend-stats") as HTMLElement;
const friendArtistsTitle = document.getElementById(
  "friend-artists-title",
) as HTMLElement;
const friendArtists = document.getElementById("friend-artists") as HTMLElement;
const friendPlaylistsTitle = document.getElementById(
  "friend-playlists-title",
) as HTMLElement;
const friendPlaylists = document.getElementById(
  "friend-playlists",
) as HTMLElement;

let currentFriendId: number | null = null;
let currentFriendName = "";

export async function openFriend(id: number): Promise<void> {
  if (!requireAuth()) return;
  showView("friend-view");
  currentFriendId = id;
  friendStatus.classList.remove("hidden");
  friendStatus.textContent = "Загружаю…";
  friendStats.innerHTML = "";
  friendArtists.innerHTML = "";
  friendArtistsTitle.classList.add("hidden");
  friendPlaylists.innerHTML = "";
  friendPlaylistsTitle.classList.add("hidden");
  try {
    const data = await userApi.getFriend(id);
    currentFriendName = data.user.name;
    friendNameEl.textContent = data.user.name;
    friendCodeEl.textContent = `код: ${data.user.friendCode}`;
    friendStatus.classList.add("hidden");
    renderProfileData(data, {
      stats: friendStats,
      artistsTitle: friendArtistsTitle,
      artists: friendArtists,
      playlistsTitle: friendPlaylistsTitle,
      playlists: friendPlaylists,
    });
  } catch (err) {
    friendStatus.textContent = `Ошибка: ${err instanceof Error ? err.message : String(err)}`;
  }
}

export function initFriendPage(): void {
  friendBackBtn.addEventListener("click", () => showView("profile-view"));
  friendChatBtn.addEventListener("click", () => {
    if (currentFriendId != null) {
      navBus.emit("open-chat", {
        id: currentFriendId,
        name: currentFriendName,
      });
    }
  });
}
