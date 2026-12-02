// frontend/src/pages/chat/index.ts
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
  sendDelete,
  sendEdit,
  sendMessage,
  setActiveChat,
  trackPayload,
} from "../../features/messenger/model";
import type { ChatMessage, Track } from "../../shared/api/types";
import { navBus } from "../../shared/lib/nav";
import { confirmDialog, promptDialog } from "../../shared/ui/dialog";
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
// Режим выбора сообщений.
const selectBtn = document.getElementById(
  "chat-select-btn",
) as HTMLButtonElement;
const selectBar = document.getElementById("chat-select-bar") as HTMLElement;
const selectCountEl = document.getElementById(
  "chat-select-count",
) as HTMLElement;
const deleteSelectedBtn = document.getElementById(
  "chat-delete-btn",
) as HTMLButtonElement;
const cancelSelectBtn = document.getElementById(
  "chat-cancel-select-btn",
) as HTMLButtonElement;

let friendId: number | null = null;

const ICON_PLAY = `<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5.14v14l11-7-11-7z"/></svg>`;
const ICON_TRACK = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>`;
const ICON_PLAYLIST = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15V6"/><path d="M18.5 18a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Z"/><path d="M12 12H3"/><path d="M16 6H3"/><path d="M12 18H3"/></svg>`;
const ICON_ROOM = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="6" x2="10" y1="11" y2="11"/><line x1="8" x2="8" y1="9" y2="13"/><line x1="15" x2="15.01" y1="12" y2="12"/><line x1="18" x2="18.01" y1="10" y2="10"/><path d="M17.32 5H6.68a4 4 0 0 0-3.978 3.59c-.006.052-.01.101-.017.152C2.604 9.416 2 14.456 2 16a3 3 0 0 0 3 3c1 0 1.5-.5 2-1l1.414-1.414A2 2 0 0 1 9.828 16h4.344a2 2 0 0 1 1.414.586L17 18c.5.5 1 1 2 1a3 3 0 0 0 3-3c0-1.545-.604-6.584-.685-7.258-.007-.05-.011-.1-.017-.151A4 4 0 0 0 17.32 5z"/></svg>`;
const ICON_TICK_SINGLE = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>`;
const ICON_TICK_DOUBLE = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 7 17l-5-5"/><path d="m22 10-7.5 7.5L13 16"/></svg>`;
const ICON_EDIT = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/></svg>`;

/** Режим выбора: только свои текстовые сообщения можно отметить. */
let selectionMode = false;
const selectedIds = new Set<number>();

function fmtTime(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" });
}

function scrollToBottom(): void {
  messagesEl.scrollTop = messagesEl.scrollHeight;
}

function updateSelectCount(): void {
  selectCountEl.textContent = `Выбрано: ${selectedIds.size}`;
  deleteSelectedBtn.disabled = selectedIds.size === 0;
}

function setSelectionMode(on: boolean): void {
  selectionMode = on;
  selectedIds.clear();
  updateSelectCount();
  selectBar.classList.toggle("hidden", !on);
  messagesEl.classList.toggle("selecting", on);
  messagesEl
    .querySelectorAll(".chat-msg.selected")
    .forEach((b) => b.classList.remove("selected"));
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
  play.innerHTML = ICON_PLAY;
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
  iconSvg: string,
  bubble: HTMLElement,
  onOpen: (id: number, name: string) => void,
): void {
  const p = payload as { id?: number; name?: string };
  const card = document.createElement("button");
  card.className = "attach-card";

  const iconEl = document.createElement("span");
  iconEl.className = "attach-card-icon";
  iconEl.innerHTML = iconSvg;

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
  bubble.dataset.msgId = String(msg.id ?? "");

  switch (msg.kind) {
    case "track":
      renderTrackCard(msg.payload, bubble);
      break;
    case "playlist":
      renderLinkCard(msg.payload, ICON_PLAYLIST, bubble, (id, name) =>
        navBus.emit("open-shared-playlist", { id, name }),
      );
      break;
    case "room":
      renderLinkCard(msg.payload, ICON_ROOM, bubble, (id) =>
        navBus.emit("open-room", { id }),
      );
      break;
    default: {
      const text = document.createElement("span");
      text.className = "msg-text";
      text.textContent = msg.body ?? "";
      bubble.appendChild(text);
    }
  }

  const time = document.createElement("span");
  time.className = "chat-msg-time";
  time.textContent = fmtTime(msg.createdAt);
  if (mine) {
    const tick = document.createElement("span");
    tick.className = msg.readAt ? "tick read" : "tick";
    tick.innerHTML = msg.readAt ? ICON_TICK_DOUBLE : ICON_TICK_SINGLE;
    time.appendChild(tick);
  }
  bubble.appendChild(time);

  // Любые СВОИ сообщения можно выбрать для удаления (текст, трек,
  // плейлист, комната). Карандаш редактирования — только у текстовых.
  if (mine) {
    bubble.classList.add("selectable");
  }
  if (mine && msg.kind === "text") {
    const actions = document.createElement("span");
    actions.className = "chat-msg-actions";
    const editBtn = document.createElement("button");
    editBtn.className = "chat-msg-action";
    editBtn.type = "button";
    editBtn.title = "Редактировать";
    editBtn.innerHTML = ICON_EDIT;
    editBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      void editMessageFlow(bubble);
    });
    actions.appendChild(editBtn);
    bubble.appendChild(actions);
  }

  messagesEl.appendChild(bubble);
}

/** Редактирование: модальное окно с текущим текстом, отправка по WS. */
async function editMessageFlow(bubble: HTMLElement): Promise<void> {
  const textEl = bubble.querySelector<HTMLElement>(".msg-text");
  const id = Number(bubble.dataset.msgId);
  if (!textEl || !id) return;
  const body = await promptDialog(
    "Изменить сообщение:",
    textEl.textContent ?? "",
    "Сохранить",
  );
  if (!body || body === textEl.textContent) return;
  if (!sendEdit(id, body)) {
    statusEl.classList.remove("hidden");
    statusEl.textContent = "Нет соединения — изменение не отправлено.";
  }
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

function sendAttachment(
  kind: "track" | "playlist" | "room",
  payload: unknown,
): void {
  if (friendId == null) return;
  if (!sendMessage(friendId, kind, undefined, payload)) {
    statusEl.classList.remove("hidden");
    statusEl.textContent = "Нет соединения — вложение не отправлено.";
    return;
  }
  attachPanel.classList.add("hidden");
}

function attachItem(
  iconSvg: string,
  label: string,
  onClick: () => void,
): HTMLElement {
  const item = document.createElement("button");
  item.className = "attach-item";

  const iconEl = document.createElement("span");
  iconEl.className = "attach-item-icon";
  iconEl.innerHTML = iconSvg;

  const textEl = document.createElement("span");
  textEl.className = "attach-item-label";
  textEl.textContent = label;

  item.append(iconEl, textEl);
  item.addEventListener("click", onClick);
  return item;
}

async function openAttachPanel(): Promise<void> {
  attachList.innerHTML = "";

  // Текущий трек из плеера.
  const track = getCurrentTrack();
  if (track) {
    attachList.appendChild(
      attachItem(ICON_TRACK, `${track.title} — ${track.artist}`, () =>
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
        attachItem(ICON_PLAYLIST, `Плейлист: ${p.name}`, () =>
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
        attachItem(ICON_ROOM, `Комната: ${r.name}`, () =>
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
  setSelectionMode(false);
  try {
    const history = await messageApi.history(id);
    statusEl.classList.add("hidden");
    for (const msg of history) appendMessage(msg);
    scrollToBottom();
    markRead(id);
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

  // Клик по пузырю в режиме выбора — отметить/снять (только свои).
  // Обработчик на capture-фазе (третий аргумент true): срабатывает РАНЬШЕ
  // кнопок-карточек внутри пузыря, поэтому в режиме выбора трек не
  // включается и плейлист/комната не открываются — пузырь просто
  // отмечается для удаления.
  messagesEl.addEventListener(
    "click",
    (e) => {
      if (!selectionMode) return;
      const bubble = (e.target as HTMLElement).closest<HTMLElement>(".chat-msg");
      if (!bubble) return;
      // Блокируем действия карточек (play / переходы) в режиме выбора.
      e.stopPropagation();
      e.preventDefault();
      if (!bubble.classList.contains("selectable")) return; // чужие не выбираем
      const id = Number(bubble.dataset.msgId);
      if (!id) return;
      if (selectedIds.has(id)) {
        selectedIds.delete(id);
        bubble.classList.remove("selected");
      } else {
        selectedIds.add(id);
        bubble.classList.add("selected");
      }
      updateSelectCount();
    },
    true,
  );

  // Кнопка «Выбрать» в шапке чата.
  selectBtn.addEventListener("click", () => setSelectionMode(!selectionMode));
  cancelSelectBtn.addEventListener("click", () => setSelectionMode(false));

  deleteSelectedBtn.addEventListener("click", async () => {
    if (selectedIds.size === 0) return;
    const n = selectedIds.size;
    const ok = await confirmDialog(
      n === 1 ? "Удалить выбранное сообщение?" : `Удалить выбранные ${n} сообщения?`,
    );
    if (!ok) return;
    const ids = [...selectedIds];
    setSelectionMode(false);
    for (const id of ids) {
      if (!sendDelete(id)) {
        statusEl.classList.remove("hidden");
        statusEl.textContent = "Нет соединения — удаление не отправлено.";
        break;
      }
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

  // Друг прочитал наши сообщения: все серые галочки → синие двойные SVG-галочки.
  chatEvents.on("read", ({ by }) => {
    if (by !== friendId) return;
    messagesEl.querySelectorAll(".chat-msg.own .tick:not(.read)").forEach((t) => {
      t.classList.add("read");
      t.innerHTML = ICON_TICK_DOUBLE;
    });
  });

  // Удаление: убираем пузырь у обеих сторон (подтверждение и пуш собеседнику).
  chatEvents.on("deleted", ({ id }) => {
    messagesEl
      .querySelector(`.chat-msg[data-msg-id="${id}"]`)
      ?.remove();
  });

  // Редактирование: подменяем текст и ставим пометку «изм.».
  chatEvents.on("edited", ({ message }) => {
    const bubble = messagesEl.querySelector<HTMLElement>(
      `.chat-msg[data-msg-id="${message.id}"]`,
    );
    if (!bubble) return;
    const textEl = bubble.querySelector<HTMLElement>(".msg-text");
    if (textEl) textEl.textContent = message.body ?? "";
    if (!bubble.querySelector(".edited-mark")) {
      const mark = document.createElement("span");
      mark.className = "edited-mark";
      mark.textContent = "изм.";
      bubble.querySelector(".chat-msg-time")?.prepend(mark);
    }
  });

  chatEvents.on("ws-error", (message) => {
    statusEl.classList.remove("hidden");
    statusEl.textContent = message;
  });
}