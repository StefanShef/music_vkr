/**
 * chat.mjs
 * WebSocket-мессенджер: личные чаты между друзьями.
 * Подключение /ws с той же сессионной кукой, что и REST; отправка и
 * push-доставка сообщений, presence (кто онлайн), heartbeat.
 * История и список бесед — через REST (server.mjs), здесь только realtime.
 */

import { WebSocketServer } from "ws";

import { SESSION_COOKIE } from "./auth.mjs";
import * as db from "./db.mjs";

const clients = new Map(); // userId -> Set<ws> (несколько вкладок)

function send(ws, obj) {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(obj));
}

function sendToUser(userId, obj) {
  const set = clients.get(userId);
  if (!set) return;
  for (const ws of set) send(ws, obj);
}

function isOnline(userId) {
  const set = clients.get(userId);
  return !!set && set.size > 0;
}

/**
 * Уведомить отправителя (senderId), что readerId прочитал его сообщения.
 * Вызывается из WS-хендлера и из REST-фолбэка (server.mjs).
 */
export function notifyRead(readerId, senderId) {
  sendToUser(senderId, {
    type: "read",
    by: readerId,
    at: new Date().toISOString(),
  });
}

function parseCookies(header) {
  const out = {};
  for (const part of String(header || "").split(";")) {
    const idx = part.indexOf("=");
    if (idx > 0) {
      out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
    }
  }
  return out;
}

// Поля трека, которые разрешено пересылать (доверия клиентскому payload нет).
const TRACK_FIELDS = [
  "title", "artist", "album", "coverUrl", "durationMs", "deezerId", "canonicalId",
];

function sanitizeTrack(p) {
  if (!p || typeof p !== "object") return null;
  const track = {};
  for (const f of TRACK_FIELDS) {
    if (p[f] !== undefined && p[f] !== null) track[f] = p[f];
  }
  if (!track.title || !track.artist) return null;
  return track;
}

async function handleClientMessage(ws, userId, msg) {
  if (msg?.type === "send") {
    const to = Number(msg.to);
    const kind = msg.kind;
    if (!Number.isInteger(to) || !["text", "track", "playlist", "room"].includes(kind)) {
      return send(ws, { type: "error", message: "нужны to и kind (text|track|playlist|room)" });
    }
    if (!(await db.areFriends(userId, to))) {
      return send(ws, { type: "error", message: "переписка доступна только с друзьями" });
    }
    let body = null;
    let payload = null;
    if (kind === "text") {
      body = String(msg.body ?? "").trim().slice(0, 2000);
      if (!body) return send(ws, { type: "error", message: "пустое сообщение" });
    } else if (kind === "track") {
      payload = sanitizeTrack(msg.payload);
      if (!payload) return send(ws, { type: "error", message: "некорректный трек" });
    } else if (kind === "playlist") {
      // Плейлист/комната резолвятся на сервере: проверка доступа + публикация.
      payload = await db.sharePlaylist(userId, Number(msg.payload?.id));
      if (!payload) return send(ws, { type: "error", message: "плейлист не найден или недоступен" });
    } else if (kind === "room") {
      payload = await db.shareRoom(userId, Number(msg.payload?.id));
      if (!payload) return send(ws, { type: "error", message: "комната не найдена или недоступна" });
    }
    const message = await db.addMessage(userId, to, kind, body, payload);
    send(ws, { type: "sent", message });
    sendToUser(to, { type: "message", message, from: userId });
    return;
  }
  if (msg?.type === "read") {
    const friendId = Number(msg.friendId);
    if (Number.isInteger(friendId)) {
      await db.markConversationRead(userId, friendId);
      // Отправителю — «сообщения прочитаны» (две синие галочки).
      notifyRead(userId, friendId);
    }
    return;
  }
  // Удаление СВОЕГО сообщения: { type: "delete", id }.
  // db.deleteMessage вернёт { id, to } — подтверждаем удалителю и
  // пушим собеседнику, чтобы пузырь исчез у обеих сторон.
  if (msg?.type === "delete") {
    const id = Number(msg.id);
    if (!Number.isInteger(id)) {
      return send(ws, { type: "error", message: "нужен id сообщения" });
    }
    const deleted = await db.deleteMessage(userId, id);
    if (!deleted) {
      return send(ws, { type: "error", message: "сообщение не найдено или не ваше" });
    }
    // id может прийти строкой (BIGINT в PostgreSQL) — приводим к числу,
    // иначе клиентский guard typeof id === "number" отбросит пакет
    // и пузырь исчезнет только после перезагрузки.
    const deletedId = Number(deleted.id);
    send(ws, { type: "deleted", id: deletedId });
    sendToUser(deleted.to, { type: "deleted", id: deletedId });
    return;
  }
  // Редактирование СВОЕГО текстового сообщения: { type: "edit", id, body }.
  if (msg?.type === "edit") {
    const id = Number(msg.id);
    const body = String(msg.body ?? "").trim().slice(0, 2000);
    if (!Number.isInteger(id) || !body) {
      return send(ws, { type: "error", message: "нужны id и непустой текст" });
    }
    const updated = await db.editMessage(userId, id, body);
    if (!updated) {
      return send(ws, { type: "error", message: "сообщение не найдено, не ваше или не текстовое" });
    }
    send(ws, { type: "edited", message: updated });
    sendToUser(updated.to, { type: "edited", message: updated });
    return;
  }
  send(ws, { type: "error", message: "неизвестный тип сообщения" });
}

export function initChat(server) {
  const wss = new WebSocketServer({ noServer: true });

  server.on("upgrade", async (req, socket, head) => {
    let pathname;
    try {
      pathname = new URL(req.url, "http://localhost").pathname;
    } catch {
      socket.destroy();
      return;
    }
    if (pathname !== "/ws") return; // чужой апгрейд — не трогаем
    try {
      const token = parseCookies(req.headers.cookie)[SESSION_COOKIE];
      const user = token ? await db.getSessionUser(token) : null;
      if (!user) {
        socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
        socket.destroy();
        return;
      }
      wss.handleUpgrade(req, socket, head, (ws) => {
        wss.emit("connection", ws, req, user);
      });
    } catch (err) {
      console.error("ws upgrade:", err.message);
      socket.destroy();
    }
  });

  wss.on("connection", async (ws, req, user) => {
    const userId = user.id;
    if (!clients.has(userId)) clients.set(userId, new Set());
    clients.get(userId).add(ws);
    ws.isAlive = true;
    void db.touchLastSeen(userId).catch(() => {});
    ws.on("pong", () => {
      ws.isAlive = true;
    });

    // Обработчик сообщений вешаем синхронно, ДО await getFriends:
    // иначе сообщение, отправленное клиентом сразу после подключения,
    // терялось (слушателя ещё не было) — гонка подключения.
    ws.on("message", async (raw) => {
      let msg;
      try {
        msg = JSON.parse(String(raw));
      } catch {
        return send(ws, { type: "error", message: "некорректный JSON" });
      }
      try {
        await handleClientMessage(ws, userId, msg);
      } catch (err) {
        console.error("ws message:", err.message);
        send(ws, { type: "error", message: "внутренняя ошибка" });
      }
    });

    let friends = [];
    try {
      friends = await db.getFriends(userId);
    } catch {
      // без друзей presence не рассылаем
    }
    // «Онлайн» друзьям — только при первом подключении из всех вкладок.
    if (clients.get(userId)?.size === 1) {
      for (const f of friends) {
        sendToUser(f.id, { type: "presence", userId, online: true });
      }
    }
    // Клиенту — список друзей, которые сейчас онлайн (если ещё на связи).
    send(ws, {
      type: "presence:list",
      userIds: friends.filter((f) => isOnline(f.id)).map((f) => f.id),
    });

    ws.on("close", () => {
      const set = clients.get(userId);
      if (set) {
        set.delete(ws);
        if (set.size === 0) {
          clients.delete(userId);
          void db.touchLastSeen(userId).catch(() => {});
          for (const f of friends) {
            sendToUser(f.id, { type: "presence", userId, online: false });
          }
        }
      }
    });
  });

  // Heartbeat: обрываем мёртвые соединения (пропавший интернет и т.п.).
  const interval = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.isAlive) {
        ws.terminate();
        continue;
      }
      ws.isAlive = false;
      ws.ping();
    }
  }, 30000);
  wss.on("close", () => clearInterval(interval));
}