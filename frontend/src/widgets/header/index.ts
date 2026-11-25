import { getCurrentUser } from "../../entities/session/model";
import { logout } from "../../features/auth/model";
import { initSearch } from "../../features/search/model";
import type { SearchHandlers } from "../../features/search/model";
import { openAuthModal } from "../../features/auth/ui/auth-modal";
import { navBus } from "../../shared/lib/nav";

/**
 * Шапка: блок аккаунта (вход / имя + разделы) и строка поиска.
 * Рендер результатов поиска делегируется странице через initHeaderSearch.
 */

const accountEl = document.getElementById("account") as HTMLElement;
const searchInput = document.getElementById("search-input") as HTMLInputElement;
const suggestEl = document.getElementById("suggest") as HTMLElement;

export function renderAccount(): void {
  accountEl.innerHTML = "";
  const user = getCurrentUser();
  if (!user) {
    const btn = document.createElement("button");
    btn.className = "auth-btn";
    btn.textContent = "Войти";
    btn.addEventListener("click", () => openAuthModal("login"));
    accountEl.appendChild(btn);
    return;
  }
  const links: [string, () => void][] = [
    [user.name, () => navBus.emit("nav:profile", undefined)],
    ["Мне нравится", () => navBus.emit("nav:likes", undefined)],
    ["Волна", () => navBus.emit("nav:wave", undefined)],
    ["Плейлисты", () => navBus.emit("nav:playlists", undefined)],
    ["Комнаты", () => navBus.emit("nav:rooms", undefined)],
  ];
  const nameBtn = document.createElement("button");
  nameBtn.className = "account-name account-link";
  nameBtn.textContent = user.name;
  nameBtn.title = "Мой профиль";
  nameBtn.addEventListener("click", links[0][1]);
  accountEl.appendChild(nameBtn);

  for (const [label, handler] of links.slice(1)) {
    const btn = document.createElement("button");
    btn.className = "account-link";
    btn.textContent = label;
    btn.addEventListener("click", handler);
    accountEl.appendChild(btn);
  }

  const logoutBtn = document.createElement("button");
  logoutBtn.className = "account-link";
  logoutBtn.textContent = "Выйти";
  logoutBtn.addEventListener("click", () => void logout());
  accountEl.appendChild(logoutBtn);
}

export function initHeader(handlers: SearchHandlers): void {
  renderAccount();
  initSearch(searchInput, suggestEl, handlers);
  navBus.on("auth:changed", renderAccount);
}
