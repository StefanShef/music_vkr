import { showView } from "../../app/router";
import { messageApi } from "../../entities/message/api";
import { playlistApi } from "../../entities/playlist/api";
import { roomApi } from "../../entities/room/api";
import { getCurrentUser } from "../../entities/session/model";
import { requireAuth } from "../../features/auth/model";
import {
  chatEvents,
  formatLastSeen,
  markRead,
  sendMessage,
  setActiveChat,
  trackPayload,
} from "../../features/messenger/model";
import type { ChatMessage, Track } from "../../shared/api/types";
import { navBus } from "../../shared/lib/nav";
import { getCurrentTrack, selectTrack } from "../../widgets/player";

/** Страница чата: переписка с другом + вложения (трек/плейлист/комната). */

const backBtn = document.getElementById("chat-back-btn") as HTMLButtonElement;
const nameEl = document.getElementById("chat-friend-name") as HTMLElement;
const onlineEl = document.getElementById("chat-online") as HTMLElement;
const statusEl = document.getElementById("chat-status") as HTMLElement;
const messagesEl = document.getElementById("chat-messages") as HTMLElement;
const attachBtn = document.getElementById(
  "chat-attach-btn",
) as HTMLButtonElement;
const attachPanel = document.getElementById("chat-attach") as HTMLElement;
const attachList = document.getElementById("chat-attach-list") as HTMLElement;
const inputEl = document.getElementById("chat-input") as HTMLInputElement;
const sendBtn = document.getElementById("chat-send-btn") as HTMLButtonElement;

let friendId: number | null = null;

function fmtTime(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" });
}

function scrollToBottom(): void {
  messagesEl.scrollTop = messagesEl.scrollHeight;
}

function renderTrackCard(payload: unknown, bubble: HTMLElement): void {
  const t = payload as Partial<Track>;
  const card = document.createElement("button");
  card.className = "attach-card";
  if (t.coverUrl) {
    const img = document.createElement("img");
    img.className = "attach-card-cover";
    img.src = t.coverUrl;
    img.alt = "";
    card.appendChild(img);
  }
  const info = document.createElement("span");
  info.className = "attach-card-info";
  const title = document.createElement("span");
  title.className = "attach-card-title";
  title.textContent = t.title ?? "Трек";
  const artist = document.createElement("span");
  artist.className = "attach-card-sub";
  artist.textContent = t.artist ?? "";
  info.appendChild(title);
  info.appendChild(artist);
  card.appendChild(info);
  const play = document.createElement("span");
  play.className = "attach-card-action";
  play.textContent = "▶";
  card.appendChild(play);
  card.addEventListener("click", () =>
    selectTrack({
      title: t.title ?? "",
      artist: t.artist ?? "",
      album: t.album ?? null,
      coverUrl: t.coverUrl ?? null,
      durationMs: t.durationMs ?? null,
      deezerId: t.deezerId ?? null,
      canonicalId: t.canonicalId,
    }),
  );
  bubble.appendChild(card);
}

function renderLinkCard(
  payload: unknown,
  icon: string,
  bubble: HTMLElement,
  onOpen: (id: number, name: string) => void,
): void {
  const p = payload as { id?: number; name?: string };
  const card = document.createElement("button");
  card.className = "attach-card";
  const iconEl = document.createElement("span");
  iconEl.className = "attach-card-icon";
  iconEl.textContent = icon;
  const info = document.createElement("span");
  info.className = "attach-card-info";
  const title = document.createElement("span");
  title.className = "attach-card-title";
  title.textContent = p.name ?? "";
  info.appendChild(title);
  card.appendChild(iconEl);
  card.appendChild(info);
  card.addEventListener("click", () => {
    if (p.id != null) onOpen(p.id, p.name ?? "");
  });
  bubble.appendChild(card);
}

function appendMessage(msg: ChatMessage): void {
  const mine = msg.senderId === getCurrentUser()?.id;
  const bubble = document.createElement("div");
  bubble.className = mine ? "chat-msg own" : "chat-msg";

  switch (msg.kind) {
    case "track":
      renderTrackCard(msg.payload, bubble);
      break;
    case "playlist":
      renderLinkCard(msg.payload, "📃", bubble, (id, name) =>
        navBus.emit("open-shared-playlist", { id, name }),
      );
      break;
    case "room":
      renderLinkCard(msg.payload, "🎮", bubble, (id) =>
        navBus.emit("open-room", { id }),
      );
      break;
    default: {
      const text = document.createElement("span");
      text.textContent = msg.body ?? "";
      bubble.appendChild(text);
    }
  }

  const time = document.createElement("span");
  time.className = "chat-msg-time";
  time.textContent = fmtTime(msg.createdAt);
  if (mine) {
    // Статус сообщения: ✓ отправлено, ✓✓ прочитано (синее).
    const tick = document.createElement("span");
    tick.className = msg.readAt ? "tick read" : "tick";
    tick.textContent = msg.readAt ? "✓✓" : "✓";
    time.appendChild(tick);
  }
  bubble.appendChild(time);

  messagesEl.appendChild(bubble);
}

function updateOnlineLabel(): void {
  if (friendId == null) return;
  onlineEl.textContent = formatLastSeen(friendId);
}

function sendText(): void {
  if (friendId == null) return;
  const text = inputEl.value.trim();
  if (!text) return;
  if (!sendMessage(friendId, "text", text)) {
    statusEl.classList.remove("hidden");
    statusEl.textContent = "Нет соединения — сообщение не отправлено.";
    return;
  }
  inputEl.value = "";
}

function sendAttachment(kind: "track" | "playlist" | "room", payload: unknown): void {
  if (friendId == null) return;
  if (!sendMessage(friendId, kind, undefined, payload)) {
    statusEl.classList.remove("hidden");
    statusEl.textContent = "Нет соединения — вложение не отправлено.";
    return;
  }
  attachPanel.classList.add("hidden");
}

function attachItem(label: string, onClick: () => void): HTMLElement {
  const item = document.createElement("button");
  item.className = "attach-item";
  item.textContent = label;
  item.addEventListener("click", onClick);
  return item;
}

async function openAttachPanel(): Promise<void> {
  attachList.innerHTML = "";

  // Текущий трек из плеера.
  const track = getCurrentTrack();
  if (track) {
    attachList.appendChild(
      attachItem(`🎵 ${track.title} — ${track.artist}`, () =>
        sendAttachment("track", trackPayload(track)),
      ),
    );
  } else {
    const none = document.createElement("div");
    none.className = "attach-empty";
    none.textContent = "Сейчас ничего не играет — трек прикрепить нельзя.";
    attachList.appendChild(none);
  }

  // Мои плейлисты.
  try {
    const playlists = await playlistApi.list();
    for (const p of playlists) {
      attachList.appendChild(
        attachItem(`📃 Плейлист: ${p.name}`, () =>
          sendAttachment("playlist", { id: p.id }),
        ),
      );
    }
  } catch {
    // список недоступен — пропускаем
  }

  // Мои комнаты.
  try {
    const { mine } = await roomApi.list();
    for (const r of mine) {
      attachList.appendChild(
        attachItem(`🎮 Комната: ${r.name}`, () =>
          sendAttachment("room", { id: r.id }),
        ),
      );
    }
  } catch {
    // список недоступен — пропускаем
  }
}

export async function openChat(id: number, name: string): Promise<void> {
  if (!requireAuth()) return;
  friendId = id;
  setActiveChat(id);
  showView("chat-view");
  nameEl.textContent = name;
  updateOnlineLabel();
  statusEl.classList.remove("hidden");
  statusEl.textContent = "Загружаю переписку…";
  messagesEl.innerHTML = "";
  attachPanel.classList.add("hidden");
  try {
    const history = await messageApi.history(id);
    statusEl.classList.add("hidden");
    for (const msg of history) appendMessage(msg);
    scrollToBottom();
    markRead(id); // открытая переписка считается прочитанной
  } catch (err) {
    statusEl.textContent = `Ошибка: ${err instanceof Error ? err.message : String(err)}`;
  }
}

export function initChatPage(): void {
  backBtn.addEventListener("click", () => {
    setActiveChat(null);
    friendId = null;
    navBus.emit("nav:messenger", undefined);
  });

  sendBtn.addEventListener("click", sendText);
  inputEl.addEventListener("keydown", (e) => {
    if (e.key === "Enter") sendText();
  });

  attachBtn.addEventListener("click", () => {
    if (attachPanel.classList.contains("hidden")) {
      attachPanel.classList.remove("hidden");
      void openAttachPanel();
    } else {
      attachPanel.classList.add("hidden");
    }
  });

  // Входящее сообщение в открытый чат: показать и прочитать.
  chatEvents.on("message", ({ message, from }) => {
    if (friendId !== from) return;
    appendMessage(message);
    scrollToBottom();
  });

  // Эхо своего сообщения (отправка шла из этого чата).
  chatEvents.on("sent", (message) => {
    if (friendId == null) return;
    appendMessage(message);
    scrollToBottom();
  });

  chatEvents.on("presence", ({ userId }) => {
    if (userId === friendId) updateOnlineLabel();
  });

  // Друг прочитал наши сообщения: все серые галочки → синие ✓✓.
  chatEvents.on("read", ({ by }) => {
    if (by !== friendId) return;
    messagesEl.querySelectorAll(".chat-msg.own .tick:not(.read)").forEach((t) => {
      t.classList.add("read");
      t.textContent = "✓✓";
    });
  });

  chatEvents.on("ws-error", (message) => {
    statusEl.classList.remove("hidden");
    statusEl.textContent = message;
  });
}
