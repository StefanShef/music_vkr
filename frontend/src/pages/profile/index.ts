// frontend/src/pages/profile/index.ts
import { showView } from "../../app/router";
import { userApi } from "../../entities/user/api";
import { renderProfileData } from "../../entities/user/ui/profile-data";
import { requireAuth } from "../../features/auth/model";
import type { FriendEntry } from "../../shared/api/types";
import { navBus } from "../../shared/lib/nav";
import { confirmDialog } from "../../shared/ui/dialog";

/**
 * Мой профиль: статистика, код друга, друзья и заявки в друзья.
 */

const profileBackBtn = document.getElementById(
  "profile-back-btn",
) as HTMLButtonElement;
const profileNameEl = document.getElementById("profile-name") as HTMLElement;
const profileCodeEl = document.getElementById("profile-code") as HTMLElement;
const copyCodeBtn = document.getElementById(
  "copy-code-btn",
) as HTMLButtonElement;
const profileStatus = document.getElementById("profile-status") as HTMLElement;
const profileStats = document.getElementById("profile-stats") as HTMLElement;
const profileArtistsTitle = document.getElementById(
  "profile-artists-title",
) as HTMLElement;
const profileArtists = document.getElementById(
  "profile-artists",
) as HTMLElement;
const profilePlaylistsTitle = document.getElementById(
  "profile-playlists-title",
) as HTMLElement;
const profilePlaylists = document.getElementById(
  "profile-playlists",
) as HTMLElement;
const friendCodeInput = document.getElementById(
  "friend-code-input",
) as HTMLInputElement;
const friendAddBtn = document.getElementById(
  "friend-add-btn",
) as HTMLButtonElement;
const friendAddError = document.getElementById(
  "friend-add-error",
) as HTMLElement;
const friendsList = document.getElementById("friends-list") as HTMLElement;
const requestsTitle = document.getElementById("requests-title") as HTMLElement;
const requestsList = document.getElementById("requests-list") as HTMLElement;

/** Таймер автоскрытия плашки под формой добавления друга. */
let friendMsgTimer: number | null = null;

/**
 * Показать плашку под формой (успех/ошибка) и спрятать через 10 секунд.
 * При повторном вызове сбрасывает предыдущий таймер — плашка из прошлой
 * сессии (до перелогина) не остаётся висеть.
 */
function showFriendMsg(text: string, ok: boolean): void {
  if (friendMsgTimer != null) {
    window.clearTimeout(friendMsgTimer);
    friendMsgTimer = null;
  }
  friendAddError.textContent = text;
  friendAddError.classList.toggle("friend-ok", ok);
  friendAddError.classList.remove("hidden");
  friendMsgTimer = window.setTimeout(() => {
    friendAddError.classList.add("hidden");
    friendMsgTimer = null;
  }, 10000);
}

function renderFriends(friends: FriendEntry[]): void {
  friendsList.innerHTML = "";
  if (friends.length === 0) {
    friendsList.innerHTML = `<div class="status">Пока нет друзей — поделитесь своим кодом</div>`;
    return;
  }
  for (const f of friends) {
    const row = document.createElement("div");
    row.className = "playlist-row";
    row.innerHTML = `<span class="playlist-name">${f.name}</span><span class="playlist-count">код: ${f.friendCode}</span>`;
    row.addEventListener("click", () =>
      navBus.emit("open-friend", { id: f.id }),
    );
    const del = document.createElement("button");
    del.className = "playlist-del";
    del.textContent = "✕";
    del.title = "Удалить из друзей";
    del.addEventListener("click", async (e) => {
      e.stopPropagation();
      if (!(await confirmDialog(`Удалить ${f.name} из друзей?`))) return;
      await userApi.removeFriend(f.id).catch(() => {});
      void openProfile();
    });
    row.appendChild(del);
    friendsList.appendChild(row);
  }
}

export async function openProfile(): Promise<void> {
  if (!requireAuth()) return;
  showView("profile-view");
  profileStatus.classList.remove("hidden");
  profileStatus.textContent = "Загружаю профиль…";
  profileStats.innerHTML = "";
  profileArtists.innerHTML = "";
  profileArtistsTitle.classList.add("hidden");
  profilePlaylists.innerHTML = "";
  profilePlaylistsTitle.classList.add("hidden");
  friendsList.innerHTML = "";
  requestsList.innerHTML = "";
  requestsTitle.classList.add("hidden");
  // Плашка «Заявка отправлена» живёт в DOM между сессиями (SPA не
  // перезагружает страницу при смене аккаунта) — очищаем её, чтобы
  // сообщение прошлого пользователя не висело в чужом профиле.
  if (friendMsgTimer != null) {
    window.clearTimeout(friendMsgTimer);
    friendMsgTimer = null;
  }
  friendAddError.classList.add("hidden");
  friendAddError.textContent = "";
  try {
    const data = await userApi.getProfile();
    profileStatus.classList.add("hidden");
    profileNameEl.textContent = data.user.name;
    profileCodeEl.textContent = data.user.friendCode;
    renderProfileData(data, {
      stats: profileStats,
      artistsTitle: profileArtistsTitle,
      artists: profileArtists,
      playlistsTitle: profilePlaylistsTitle,
      playlists: profilePlaylists,
    });
    renderFriends(data.friends);

    const reqs = data.friendRequests;
    if (reqs && (reqs.incoming.length > 0 || reqs.outgoing.length > 0)) {
      requestsTitle.classList.remove("hidden");
      for (const r of reqs.incoming) {
        const row = document.createElement("div");
        row.className = "playlist-row";
        const label = document.createElement("span");
        label.className = "playlist-name";
        label.textContent = `${r.name} хочет добавить вас в друзья`;
        const accept = document.createElement("button");
        accept.className = "req-accept";
        accept.textContent = "Принять";
        accept.addEventListener("click", async () => {
          await userApi.acceptRequest(r.id).catch(() => {});
          void openProfile();
        });
        const reject = document.createElement("button");
        reject.className = "playlist-del";
        reject.textContent = "✕";
        reject.title = "Отклонить";
        reject.addEventListener("click", async () => {
          await userApi.rejectRequest(r.id).catch(() => {});
          void openProfile();
        });
        row.append(label, accept, reject);
        requestsList.appendChild(row);
      }
      for (const r of reqs.outgoing) {
        const row = document.createElement("div");
        row.className = "playlist-row friend-ok";
        row.innerHTML = `<span class="playlist-name">Заявка отправлена: ${r.name}</span>`;
        requestsList.appendChild(row);
      }
    }
  } catch (err) {
    profileStatus.textContent = `Ошибка: ${err instanceof Error ? err.message : String(err)}`;
  }
}

async function addFriendByCode(): Promise<void> {
  const code = friendCodeInput.value.trim();
  if (!code) return;
  friendAddError.classList.remove("friend-ok");
  friendAddBtn.disabled = true;
  try {
    const data = await userApi.sendFriendRequest(code);
    if (data.status === "sent") {
      friendCodeInput.value = "";
      showFriendMsg("Заявка отправлена", true);
    } else if (data.status === "accepted") {
      friendCodeInput.value = "";
      showFriendMsg(`Вы теперь друзья с ${data.friend?.name}!`, true);
      void openProfile();
    }
  } catch (err) {
    showFriendMsg(err instanceof Error ? err.message : String(err), false);
  } finally {
    friendAddBtn.disabled = false;
  }
}

export function initProfilePage(): void {
  profileBackBtn.addEventListener("click", () => showView("main-view"));
  copyCodeBtn.addEventListener("click", async () => {
    const code = profileCodeEl.textContent ?? "";
    try {
      await navigator.clipboard.writeText(code);
      copyCodeBtn.textContent = "Скопировано ✓";
    } catch {
      copyCodeBtn.textContent = code; // clipboard недоступен — покажем код
    }
    setTimeout(() => (copyCodeBtn.textContent = "Копировать"), 1500);
  });
  friendAddBtn.addEventListener("click", () => void addFriendByCode());
  friendCodeInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") void addFriendByCode();
  });
}