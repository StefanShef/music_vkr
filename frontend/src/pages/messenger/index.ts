import { showView } from "../../app/router";
import { messageApi } from "../../entities/message/api";
import { getCurrentUser } from "../../entities/session/model";
import { requireAuth } from "../../features/auth/model";
import {
  chatEvents,
  formatSeenAt,
  isOnline,
} from "../../features/messenger/model";
import type { ConversationEntry } from "../../shared/api/types";
import { navBus } from "../../shared/lib/nav";

/** Страница «Сообщения»: список бесед с друзьями. */

const backBtn = document.getElementById(
  "messenger-back-btn",
) as HTMLButtonElement;
const statusEl = document.getElementById("messenger-status") as HTMLElement;
const listEl = document.getElementById("conversations-list") as HTMLElement;

function previewText(c: ConversationEntry): string {
  const mine = c.lastSenderId != null && c.lastSenderId === getCurrentUser()?.id;
  const prefix = mine ? "Вы: " : "";
  switch (c.lastKind) {
    case "text":
      return prefix + (c.lastBody ?? "");
    case "track": {
      const t = c.lastPayload as { title?: string; artist?: string } | null;
      return `${prefix}🎵 ${t?.title ?? "трек"} — ${t?.artist ?? ""}`;
    }
    case "playlist": {
      const p = c.lastPayload as { name?: string } | null;
      return `${prefix}📃 Плейлист: ${p?.name ?? ""}`;
    }
    case "room": {
      const r = c.lastPayload as { name?: string } | null;
      return `${prefix}🎮 Комната: ${r?.name ?? ""}`;
    }
    default:
      return "Нет сообщений — напишите первым";
  }
}

function renderList(conversations: ConversationEntry[]): void {
  listEl.innerHTML = "";
  if (conversations.length === 0) {
    const empty = document.createElement("div");
    empty.className = "status";
    empty.textContent = "Пока нет друзей — добавьте их в профиле по коду.";
    listEl.appendChild(empty);
    return;
  }
  for (const c of conversations) {
    const row = document.createElement("button");
    row.className = "conv-row";

    const avatar = document.createElement("span");
    avatar.className = "conv-avatar";
    avatar.textContent = (c.name || "?").slice(0, 1).toUpperCase();

    const main = document.createElement("span");
    main.className = "conv-main";

    const nameRow = document.createElement("span");
    nameRow.className = "conv-name-row";
    const name = document.createElement("span");
    name.className = "conv-name";
    name.textContent = c.name;
    nameRow.appendChild(name);
    if (isOnline(c.friendId)) {
      const dot = document.createElement("span");
      dot.className = "online-dot";
      dot.title = "Онлайн";
      nameRow.appendChild(dot);
    } else {
      const seen = formatSeenAt(c.lastSeenAt);
      if (seen) {
        const seenEl = document.createElement("span");
        seenEl.className = "conv-seen";
        seenEl.textContent = seen;
        nameRow.appendChild(seenEl);
      }
    }

    const preview = document.createElement("span");
    preview.className = "conv-preview";
    preview.textContent = previewText(c);

    main.appendChild(nameRow);
    main.appendChild(preview);
    row.appendChild(avatar);
    row.appendChild(main);

    if (c.unreadCount > 0) {
      const badge = document.createElement("span");
      badge.className = "unread-badge";
      badge.textContent = String(c.unreadCount);
      row.appendChild(badge);
    }

    row.addEventListener("click", () =>
      navBus.emit("open-chat", { id: c.friendId, name: c.name }),
    );
    listEl.appendChild(row);
  }
}

export async function openMessenger(): Promise<void> {
  if (!requireAuth()) return;
  showView("messenger-view");
  statusEl.classList.remove("hidden");
  statusEl.textContent = "Загружаю беседы…";
  try {
    const { conversations } = await messageApi.overview();
    statusEl.classList.add("hidden");
    renderList(conversations);
  } catch (err) {
    statusEl.textContent = `Ошибка: ${err instanceof Error ? err.message : String(err)}`;
  }
}

export function initMessengerPage(): void {
  backBtn.addEventListener("click", () => showView("main-view"));
  // Живые обновления списка, пока страница открыта.
  const refreshIfVisible = () => {
    if (!listEl.closest(".hidden")) void openMessenger();
  };
  chatEvents.on("message", refreshIfVisible);
  chatEvents.on("sent", refreshIfVisible);
  chatEvents.on("presence", refreshIfVisible);
  chatEvents.on("presence:list", refreshIfVisible);
}
