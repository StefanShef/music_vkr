// frontend/src/features/messenger/model.ts
import { messageApi } from "../../entities/message/api";
import type {
  ChatMessage,
  MessageKind,
  Track,
} from "../../shared/api/types";
import { Bus } from "../../shared/lib/bus";

/**
 * WebSocket-клиент мессенджера (/ws): realtime-сообщения, presence
 * и счётчик непрочитанных. История — через REST (entities/message).
 * Работает поверх той же сессионной куки, что и REST.
 */

export interface ChatEvents extends Record<string, unknown> {
  /** Входящее сообщение от друга. */
  message: { message: ChatMessage; from: number };
  /** Подтверждение отправки (эхо своего сообщения). */
  sent: ChatMessage;
  /** Моё сообщение удалено (подтверждение) или удалено собеседником. */
  deleted: { id: number };
  /** Моё сообщение отредактировано (подтверждение) или изменено собеседником. */
  edited: { message: ChatMessage };
  presence: { userId: number; online: boolean };
  "presence:list": number[];
  /** Друг прочитал наши сообщения (две синие галочки). */
  read: { by: number; at: string };
  /** Ошибка протокола от сервера (не друзья, пустое сообщение…). */
  "ws-error": string;
  /** Изменилось суммарное число непрочитанных. */
  unread: number;
  open: void;
  close: void;
}

export const chatEvents = new Bus<ChatEvents>();

/** Друзья, которые сейчас онлайн (по presence от сервера). */
export const onlineFriends = new Set<number>();

/** Последняя отметка «был(а) в сети» по каждому другу (ISO или null). */
const lastSeenByFriend = new Map<number, string | null>();

export function getLastSeen(friendId: number): string | null {
  return lastSeenByFriend.get(friendId) ?? null;
}

/** Чистый форматтер ISO-отметки: «только что», «в 12:30», «вчера…», дата. */
export function formatSeenAt(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  const now = new Date();
  const time = d.toLocaleTimeString("ru-RU", {
    hour: "2-digit",
    minute: "2-digit",
  });
  if (now.getTime() - d.getTime() < 60_000) return "был(а) в сети только что";
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (d >= today) return `был(а) в сети в ${time}`;
  const yesterday = new Date(today.getTime() - 86_400_000);
  if (d >= yesterday) return `был(а) в сети вчера в ${time}`;
  return `был(а) в сети ${d.toLocaleDateString("ru-RU")} в ${time}`;
}

/** Подпись статуса друга: «онлайн» или «был(а) в сети …». */
export function formatLastSeen(friendId: number): string {
  if (onlineFriends.has(friendId)) return "онлайн";
  return formatSeenAt(lastSeenByFriend.get(friendId));
}

let ws: WebSocket | null = null;
let running = false;
let reconnectDelay = 1000;
let reconnectTimer: number | null = null;
let activeChatFriendId: number | null = null;
const unreadByFriend = new Map<number, number>();

function emitUnread(): void {
  let total = 0;
  for (const n of unreadByFriend.values()) total += n;
  chatEvents.emit("unread", total);
}

/** Загрузить счётчики непрочитанных из REST (старт сессии). */
async function loadUnread(): Promise<void> {
  try {
    const { conversations } = await messageApi.overview();
    unreadByFriend.clear();
    for (const c of conversations) {
      unreadByFriend.set(c.friendId, c.unreadCount);
      lastSeenByFriend.set(c.friendId, c.lastSeenAt ?? null);
    }
    emitUnread();
  } catch {
    // Не страшно: счётчик догонит по входящим сообщениям.
  }
}

export function isOnline(userId: number): boolean {
  return onlineFriends.has(userId);
}

/** Чат, который сейчас открыт на экране (null — не открыт). */
export function setActiveChat(friendId: number | null): void {
  activeChatFriendId = friendId;
}

/** Отметить переписку прочитанной и сбросить локальный счётчик. */
export function markRead(friendId: number): void {
  unreadByFriend.set(friendId, 0);
  emitUnread();
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ type: "read", friendId }));
  } else {
    void messageApi.markRead(friendId).catch(() => {});
  }
}

/** Отправить сообщение другу. Возвращает false, если сокет не подключён. */
export function sendMessage(
  to: number,
  kind: MessageKind,
  body?: string,
  payload?: unknown,
): boolean {
  if (!ws || ws.readyState !== WebSocket.OPEN) return false;
  ws.send(JSON.stringify({ type: "send", to, kind, body, payload }));
  return true;
}

/** Удалить СВОЁ сообщение (id — id сообщения). false — сокет не подключён. */
export function sendDelete(id: number): boolean {
  if (!ws || ws.readyState !== WebSocket.OPEN) return false;
  ws.send(JSON.stringify({ type: "delete", id }));
  return true;
}

/** Отредактировать СВОЁ текстовое сообщение. false — сокет не подключён. */
export function sendEdit(id: number, body: string): boolean {
  if (!ws || ws.readyState !== WebSocket.OPEN) return false;
  ws.send(JSON.stringify({ type: "edit", id, body }));
  return true;
}

function handleServerMessage(raw: unknown): void {
  const msg = raw as {
    type?: string;
    message?: ChatMessage;
    from?: number;
    id?: number | string;
    userId?: number;
    online?: boolean;
    userIds?: number[];
  };
  if (!msg || typeof msg.type !== "string") return;
  switch (msg.type) {
    case "message":
      if (msg.message && typeof msg.from === "number") {
        // В открытом чате сообщение сразу читаем — без накрутки счётчика.
        if (activeChatFriendId === msg.from) {
          markRead(msg.from);
        } else {
          unreadByFriend.set(
            msg.from,
            (unreadByFriend.get(msg.from) ?? 0) + 1,
          );
          emitUnread();
        }
        chatEvents.emit("message", { message: msg.message, from: msg.from });
      }
      break;
    case "sent":
      if (msg.message) chatEvents.emit("sent", msg.message);
      break;
    case "deleted":
      // id может прийти строкой (BIGINT в PostgreSQL) — принимаем оба типа.
      if (msg.id !== undefined && msg.id !== null) {
        chatEvents.emit("deleted", { id: Number(msg.id) });
      }
      break;
    case "edited":
      if (msg.message) chatEvents.emit("edited", { message: msg.message });
      break;
    case "presence":
      if (typeof msg.userId === "number") {
        if (msg.online) {
          onlineFriends.add(msg.userId);
        } else {
          onlineFriends.delete(msg.userId);
          // Ушёл в офлайн — «был(а) в сети» прямо сейчас.
          lastSeenByFriend.set(msg.userId, new Date().toISOString());
        }
        chatEvents.emit("presence", {
          userId: msg.userId,
          online: Boolean(msg.online),
        });
      }
      break;
    case "read":
      if (typeof (msg as { by?: number }).by === "number") {
        chatEvents.emit("read", {
          by: (msg as { by: number }).by,
          at: String((msg as { at?: string }).at ?? ""),
        });
      }
      break;
    case "presence:list":
      onlineFriends.clear();
      for (const id of msg.userIds ?? []) onlineFriends.add(id);
      chatEvents.emit("presence:list", msg.userIds ?? []);
      break;
    case "error":
      chatEvents.emit("ws-error", String((msg as { message?: string }).message ?? "ошибка"));
      break;
  }
}

function connect(): void {
  if (!running) return;
  const proto = location.protocol === "https:" ? "wss:" : "ws:";
  const socket = new WebSocket(`${proto}//${location.host}/ws`);
  ws = socket;

  socket.addEventListener("open", () => {
    reconnectDelay = 1000;
    void loadUnread();
    chatEvents.emit("open", undefined);
  });
  socket.addEventListener("message", (e) => {
    try {
      handleServerMessage(JSON.parse(String(e.data)));
    } catch {
      // битый кадр игнорируем
    }
  });
  socket.addEventListener("close", () => {
    if (ws === socket) ws = null;
    chatEvents.emit("close", undefined);
    if (!running) return;
    // Переподключение с экспоненциальным backoff (до 15 с).
    reconnectTimer = window.setTimeout(connect, reconnectDelay);
    reconnectDelay = Math.min(reconnectDelay * 2, 15000);
  });
}

/** Запустить realtime-сессию (после входа). Идемпотентно. */
export function startChat(): void {
  if (running) return;
  running = true;
  connect();
}

/** Остановить realtime-сессию (выход из аккаунта). */
export function stopChat(): void {
  running = false;
  if (reconnectTimer != null) {
    window.clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  onlineFriends.clear();
  unreadByFriend.clear();
  lastSeenByFriend.clear();
  activeChatFriendId = null;
  emitUnread();
  ws?.close();
  ws = null;
}

/** Удобный хелпер: отправить текущий трек как вложение. */
export function trackPayload(track: Track): Record<string, unknown> {
  return {
    title: track.title,
    artist: track.artist,
    album: track.album ?? undefined,
    coverUrl: track.coverUrl ?? undefined,
    durationMs: track.durationMs ?? undefined,
    deezerId: track.deezerId ?? undefined,
    canonicalId: track.canonicalId ?? undefined,
  };
}