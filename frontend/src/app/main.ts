import "./styles.css";

import { initAuthModal } from "../features/auth/ui/auth-modal";
import { refreshMe } from "../features/auth/model";
import { loadLikedIds } from "../features/like-track/model";
import { loadDownloadedIds } from "../features/download-track/model";
import { getCurrentUser } from "../entities/session/model";
import { startChat, stopChat } from "../features/messenger/model";
import { navBus } from "../shared/lib/nav";
import { initHeader } from "../widgets/header";
import { initPlayer, refreshDownloadBtn, refreshLikeBtn } from "../widgets/player";
import { registerView, showView } from "./router";
import {
  getSearchHandlers,
  initMainPage,
  loadRecommendations,
  loadTracks,
} from "../pages/main";
import { initArtistPage, openArtist } from "../pages/artist";
import { initAlbumPage, openAlbum } from "../pages/album";
import { initLikesPage, openLikes } from "../pages/likes";
import { initPlaylistsPage, openPlaylists } from "../pages/playlists";
import {
  initPlaylistPage,
  openPlaylist,
  openSharedPlaylist,
} from "../pages/playlist";
import { initProfilePage, openProfile } from "../pages/profile";
import { initFriendPage, openFriend } from "../pages/friend";
import { initRoomsPage, openRooms } from "../pages/rooms";
import { initRoomPage, openRoom } from "../pages/room";
import { initGamePage } from "../pages/game";
import { initWavePage, openWave } from "../pages/wave";
import { initMessengerPage, openMessenger } from "../pages/messenger";
import { initChatPage, openChat } from "../pages/chat";

// Регистрация «страниц» роутера (id совпадают с index.html).
const VIEW_IDS = [
  "main-view",
  "artist-view",
  "album-view",
  "likes-view",
  "playlists-view",
  "playlist-view",
  "profile-view",
  "friend-view",
  "rooms-view",
  "room-view",
  "game-view",
  "wave-view",
  "messenger-view",
  "chat-view",
];
for (const id of VIEW_IDS) {
  registerView(id, document.getElementById(id) as HTMLElement);
}

// Сквозные виджеты и модалки.
initAuthModal();
initPlayer();
initHeader(getSearchHandlers());

// Страницы: привязка статических слушателей.
initMainPage();
initArtistPage();
initAlbumPage();
initLikesPage();
initPlaylistsPage();
initPlaylistPage();
initProfilePage();
initFriendPage();
initRoomsPage();
initRoomPage();
initGamePage();
initWavePage();
initMessengerPage();
initChatPage();

// Навигация по событиям шины (эмитят виджеты, фичи и страницы).
navBus.on("open-artist", ({ name }) => void openArtist(name));
navBus.on("open-album", ({ album, artist }) => void openAlbum(album, artist));
navBus.on("nav:likes", () => void openLikes());
navBus.on("nav:playlists", () => void openPlaylists());
navBus.on("open-playlist", ({ id }) => void openPlaylist(id));
navBus.on("open-shared-playlist", ({ id, name }) =>
  void openSharedPlaylist(id, name),
);
navBus.on("nav:wave", () => openWave());
navBus.on("nav:profile", () => void openProfile());
navBus.on("open-friend", ({ id }) => void openFriend(id));
navBus.on("nav:rooms", () => void openRooms());
navBus.on("open-room", ({ id }) => void openRoom(id));
navBus.on("nav:messenger", () => void openMessenger());
navBus.on("open-chat", ({ id, name }) => void openChat(id, name));
navBus.on("nav:main", () => showView("main-view"));
// "recs:reload" обрабатывает страница main.

// Мессенджер: realtime-подключение живёт, пока есть авторизованный пользователь.
navBus.on("auth:changed", () => {
  if (getCurrentUser()) startChat();
  else stopChat();
});

// Первичная загрузка: треки сразу, остальное — после восстановления сессии.
void loadTracks();
void refreshMe().then(async () => {
  // Лайки и скачанные нужны для подсветки ♥/↓ в панели плеера.
  await Promise.all([loadLikedIds(), loadDownloadedIds()]);
  refreshLikeBtn();
  refreshDownloadBtn();
  void loadRecommendations();
});
