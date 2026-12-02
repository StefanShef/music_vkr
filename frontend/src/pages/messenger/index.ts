// frontend/src/pages/messenger/index.ts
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

/* Маленькие SVG-иконки в фирменном стиле сайта (вместо эмодзи 🎵 📃 🎮). */
const ICON_TRACK_SM = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>`;
const ICON_PLAYLIST_SM = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15V6"/><path d="M18.5 18a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Z"/><path d="M12 12H3"/><path d="M16 6H3"/><path d="M12 18H3"/></svg>`;
const ICON_ROOM_SM = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="6" x2="10" y1="11" y2="11"/><line x1="8" x2="8" y1="9" y2="13"/><line x1="15" x2="15.01" y1="12" y2="12"/><line x1="18" x2="18.01" y1="10" y2="10"/><path d="M17.32 5H6.68a4 4 0 0 0-3.978 3.59c-.006.052-.01.101-.017.152C2.604 9.416 2 14.456 2 16a3 3 0 0 0 3 3c1 0 1.5-.5 2-1l1.414-1.414A2 2 0 0 1 9.828 16h4.344a2 2 0 0 1 1.414.586L17 18c.5.5 1 1 2 1a3 3 0 0 0 3-3c0-1.545-.604-6.584-.685-7.258-.007-.05-.011-.1-.017-.151A4 4 0 0 0 17.32 5z"/></svg>`;

interface PreviewParts {
  icon: string | null;
  text: string;
}

function previewParts(c: ConversationEntry): PreviewParts {
  const mine =
    c.lastSenderId != null && c.lastSenderId === getCurrentUser()?.id;
  const prefix = mine ? "Вы: " : "";
  switch (c.lastKind) {
    case "text":
      return { icon: null, text: prefix + (c.lastBody ?? "") };
    case "track": {
      const t = c.lastPayload as { title?: string; artist?: string } | null;
      return {
        icon: ICON_TRACK_SM,
        text: `${prefix}${t?.title ?? "трек"} — ${t?.artist ?? ""}`,
      };
    }
    case "playlist": {
      const p = c.lastPayload as { name?: string } | null;
      return { icon: ICON_PLAYLIST_SM, text: `${prefix}Плейлист: ${p?.name ?? ""}` };
    }
    case "room": {
      const r = c.lastPayload as { name?: string } | null;
      return { icon: ICON_ROOM_SM, text: `${prefix}Комната: ${r?.name ?? ""}` };
    }
    default:
      return { icon: null, text: "Нет сообщений — напишите первым" };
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
    const parts = previewParts(c);
    if (parts.icon) {
      const iconEl = document.createElement("span");
      iconEl.className = "conv-preview-icon";
      iconEl.innerHTML = parts.icon;
      preview.appendChild(iconEl);
    }
    preview.appendChild(document.createTextNode(parts.text));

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