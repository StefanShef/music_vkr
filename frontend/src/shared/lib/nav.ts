import type { AlbumSummary, ArtistData, RoomDetails } from "../api/types";
import { Bus } from "./bus";

/**
 * События навигации и сквозных сигналов UI.
 * Страницы подписываются на «свои» события в app/main.ts,
 * эмитить может любой слой — так избегаем циклических импортов.
 */
export interface NavEvents extends Record<string, unknown> {
  "nav:main": void;
  "open-artist": { name: string };
  /** Возврат со страницы альбома к закэшированному исполнителю. */
  "artist:show-cached": ArtistData;
  "open-album": { album: AlbumSummary; artist: ArtistData | null };
  "nav:likes": void;
  "nav:playlists": void;
  "open-playlist": { id: number };
  "open-shared-playlist": { id: number; name: string };
  "nav:wave": void;
  "nav:profile": void;
  "open-friend": { id: number };
  "nav:rooms": void;
  "open-room": { id: number };
  "nav:messenger": void;
  "open-chat": { id: number; name: string };
  /** Запуск игры «Угадай мелодию» по данным комнаты. */
  "game:start": RoomDetails;
  /** Прервать текущую игру (переход на другую страницу). */
  "game:stop": void;
  /** Кто-то попытался выполнить действие без авторизации. */
  "auth:required": void;
  /** Сессия изменилась (вход/выход/восстановление) — обновить шапку. */
  "auth:changed": void;
  /** Перезагрузить блок рекомендаций (логин/логаут). */
  "recs:reload": void;
  /** Состав плейлистов изменился (например, скачан трек) — обновить страницу. */
  "playlists:changed": void;
}

export const navBus = new Bus<NavEvents>();
