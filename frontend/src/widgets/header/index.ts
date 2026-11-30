import { getCurrentUser } from "../../entities/session/model";
import { logout } from "../../features/auth/model";
import { initSearch } from "../../features/search/model";
import type { SearchHandlers } from "../../features/search/model";
import { openAuthModal } from "../../features/auth/ui/auth-modal";
import { chatEvents } from "../../features/messenger/model";
import { navBus } from "../../shared/lib/nav";

/**
 * Шапка: блок аккаунта, поиск, живая лента трендов и кастомные выпадающие списки.
 */

const accountEl = document.getElementById("account") as HTMLElement;
const searchInput = document.getElementById("search-input") as HTMLInputElement;
const homeBtn = document.getElementById("home-btn") as HTMLElement;
const suggestEl = document.getElementById("suggest") as HTMLElement;

let msgBadge: HTMLElement | null = null;
let lastUnread = 0;

const NAV_ICONS: Record<string, string> = {
  profile: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>`,
  likes: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/></svg>`,
  wave: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12h3l2-6 4 12 3-9 2 6 2-3h4"/></svg>`,
  playlists: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15V6"/><path d="M18.5 18a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Z"/><path d="M12 12H3"/><path d="M16 6H3"/><path d="M12 18H3"/></svg>`,
  rooms: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>`,
  messenger: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z"/></svg>`,
  logout: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" x2="9" y1="12" y2="12"/></svg>`,
};

const ICON_PLAYLIST = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15V6"/><path d="M18.5 18a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Z"/><path d="M12 12H3"/><path d="M16 6H3"/><path d="M12 18H3"/></svg>`;
const ICON_CHEVRON = `<svg class="custom-select-arrow" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>`;
const ICON_CHECK_CIRCLE = `<svg class="custom-select-check" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="m9 12 2 2 4-4"/></svg>`;

function clearActive(): void {
  accountEl
    .querySelectorAll(".account-link.active")
    .forEach((el) => el.classList.remove("active"));
}

function setActiveNav(id: string): void {
  clearActive();
  const target = accountEl.querySelector(`[data-view="${id}"]`);
  target?.classList.add("active");
}

function updateMsgBadge(unread: number): void {
  lastUnread = unread;
  if (!msgBadge) return;
  msgBadge.classList.toggle("hidden", unread <= 0);
  msgBadge.textContent = unread > 99 ? "99+" : String(unread);
}

export function renderAccount(): void {
  accountEl.innerHTML = "";
  msgBadge = null;
  const user = getCurrentUser();
  if (!user) {
    const btn = document.createElement("button");
    btn.className = "auth-btn btn-with-icon";
    btn.innerHTML = `${NAV_ICONS.profile}<span>Войти</span>`;
    btn.addEventListener("click", () => openAuthModal("login"));
    accountEl.appendChild(btn);
    return;
  }

  const navBar = document.createElement("nav");
  navBar.className = "account-nav";
  navBar.setAttribute("aria-label", "Разделы аккаунта");

  const nameBtn = document.createElement("button");
  nameBtn.className = "account-name account-link";
  nameBtn.setAttribute("data-view", "profile");
  nameBtn.title = "Мой профиль";
  const initial = (user.name.trim()[0] ?? "U").toUpperCase();
  nameBtn.innerHTML = `<span class="account-avatar">${initial}</span><span>${user.name}</span>`;
  nameBtn.addEventListener("click", () => {
    setActiveNav("profile");
    navBus.emit("nav:profile", undefined);
  });
  navBar.appendChild(nameBtn);

  const links: [string, string, () => void][] = [
    ["Мне нравится", "likes", () => navBus.emit("nav:likes", undefined)],
    ["Волна", "wave", () => navBus.emit("nav:wave", undefined)],
    ["Плейлисты", "playlists", () => navBus.emit("nav:playlists", undefined)],
    ["Комнаты", "rooms", () => navBus.emit("nav:rooms", undefined)],
  ];

  for (const [label, id, handler] of links) {
    const btn = document.createElement("button");
    btn.className = "account-link";
    btn.setAttribute("data-view", id);
    btn.innerHTML = `${NAV_ICONS[id]}<span>${label}</span>`;
    btn.addEventListener("click", () => {
      setActiveNav(id);
      handler();
    });
    navBar.appendChild(btn);
  }

  const msgBtn = document.createElement("button");
  msgBtn.className = "account-link msg-link";
  msgBtn.setAttribute("data-view", "messenger");
  msgBtn.innerHTML = `${NAV_ICONS.messenger}<span>Сообщения</span>`;
  msgBadge = document.createElement("span");
  msgBadge.className = "msg-badge hidden";
  msgBtn.appendChild(msgBadge);
  msgBtn.addEventListener("click", () => {
    setActiveNav("messenger");
    navBus.emit("nav:messenger", undefined);
  });
  navBar.appendChild(msgBtn);
  updateMsgBadge(lastUnread);

  const logoutBtn = document.createElement("button");
  logoutBtn.className = "account-link account-logout";
  logoutBtn.title = "Выйти";
  logoutBtn.innerHTML = `${NAV_ICONS.logout}<span>Выйти</span>`;
  logoutBtn.addEventListener("click", () => void logout());
  navBar.appendChild(logoutBtn);

  accountEl.appendChild(navBar);
}

function initTrendingMarquee(): void {
  const chartGrid = document.getElementById("chart-grid");
  const marqueeEl = document.getElementById("trending-marquee");
  if (!chartGrid || !marqueeEl) return;

  const build = () => {
    const cards = Array.from(chartGrid.querySelectorAll<HTMLElement>(".card"));
    if (cards.length === 0) return;

    const topCards = cards.slice(0, 12);
    marqueeEl.innerHTML = `
      <div class="marquee-header">
        <span class="marquee-dot"></span>
        <span class="marquee-label">Сейчас в чарте</span>
      </div>
      <div class="marquee-viewport">
        <div class="marquee-track"></div>
      </div>
    `;

    const track = marqueeEl.querySelector(".marquee-track") as HTMLElement;
    const createItems = () => {
      for (const card of topCards) {
        const img = card.querySelector<HTMLImageElement>(".cover-wrap img");
        const title =
          card.querySelector(".card-title")?.textContent?.trim() ?? "";
        const artist =
          card.querySelector(".card-artist-name")?.textContent?.trim() ??
          card.querySelector(".card-artist")?.textContent?.trim() ??
          "";

        const pill = document.createElement("button");
        pill.type = "button";
        pill.className = "marquee-item";
        pill.innerHTML = `
          ${
            img?.src
              ? `<img class="marquee-cover" src="${img.src}" alt="" />`
              : `<span class="marquee-cover marquee-cover-empty">♪</span>`
          }
          <span class="marquee-meta">
            <span class="marquee-title"></span>
            <span class="marquee-artist"></span>
          </span>
        `;
        (pill.querySelector(".marquee-title") as HTMLElement).textContent = title;
        (pill.querySelector(".marquee-artist") as HTMLElement).textContent =
          artist;
        pill.addEventListener("click", () => card.click());
        track.appendChild(pill);
      }
    };

    createItems();
    createItems();
    marqueeEl.classList.remove("hidden");
  };

  build();
  const observer = new MutationObserver(build);
  observer.observe(chartGrid, { childList: true });
}

function initCustomSelects(): void {
  const selects = document.querySelectorAll<HTMLSelectElement>(
    "#room-playlist-select, #playlist-member-select",
  );

  selects.forEach((select) => {
    if (select.dataset.customized === "1") return;
    select.dataset.customized = "1";
    select.classList.add("native-select-hidden");

    const wrapper = document.createElement("div");
    wrapper.className = "custom-select";

    const trigger = document.createElement("button");
    trigger.type = "button";
    trigger.className = "custom-select-trigger";
    trigger.innerHTML = `
      <span class="custom-select-icon">${ICON_PLAYLIST}</span>
      <span class="custom-select-label"></span>
      ${ICON_CHEVRON}
    `;

    const menu = document.createElement("div");
    menu.className = "custom-select-menu hidden";

    wrapper.append(trigger, menu);
    select.insertAdjacentElement("afterend", wrapper);

    const labelEl = trigger.querySelector(".custom-select-label") as HTMLElement;

    const sync = () => {
      const options = Array.from(select.options);
      const selected = options[select.selectedIndex] ?? options[0];
      labelEl.textContent =
        selected?.textContent?.trim() || "Выберите вариант…";
      trigger.disabled = options.length === 0;

      menu.innerHTML = "";
      if (options.length === 0) {
        menu.innerHTML = `<div class="custom-select-empty">Нет доступных вариантов</div>`;
        return;
      }

      for (const opt of options) {
        const item = document.createElement("button");
        item.type = "button";
        item.className = "custom-select-option";
        if (opt.value === select.value) item.classList.add("is-selected");

        item.innerHTML = `
          <span class="custom-select-opt-icon">${ICON_PLAYLIST}</span>
          <span class="custom-select-opt-text"></span>
          ${ICON_CHECK_CIRCLE}
        `;
        (
          item.querySelector(".custom-select-opt-text") as HTMLElement
        ).textContent = opt.textContent ?? "";

        item.addEventListener("click", () => {
          select.value = opt.value;
          select.dispatchEvent(new Event("change", { bubbles: true }));
          wrapper.classList.remove("open");
          menu.classList.add("hidden");
          sync();
        });

        menu.appendChild(item);
      }
    };

    trigger.addEventListener("click", (e) => {
      e.stopPropagation();
      const willOpen = menu.classList.contains("hidden");
      document.querySelectorAll(".custom-select.open").forEach((el) => {
        el.classList.remove("open");
        el.querySelector(".custom-select-menu")?.classList.add("hidden");
      });
      if (willOpen) {
        wrapper.classList.add("open");
        menu.classList.remove("hidden");
      }
    });

    select.addEventListener("change", sync);
    const observer = new MutationObserver(sync);
    observer.observe(select, {
      childList: true,
      subtree: true,
      attributes: true,
    });
    sync();
  });

  document.addEventListener("click", (e) => {
    document.querySelectorAll(".custom-select.open").forEach((el) => {
      if (!el.contains(e.target as Node)) {
        el.classList.remove("open");
        el.querySelector(".custom-select-menu")?.classList.add("hidden");
      }
    });
  });
}

function initScrollTop(): void {
  const btn = document.getElementById("scroll-top-btn");
  const mainView = document.getElementById("main-view");
  if (!btn || !mainView) return;

  const updateVisibility = () => {
    const isMain = !mainView.classList.contains("hidden");
    const scrolled = window.scrollY > 280;
    btn.classList.toggle("visible", isMain && scrolled);
  };

  window.addEventListener("scroll", updateVisibility, { passive: true });

  const observer = new MutationObserver(updateVisibility);
  observer.observe(mainView, { attributes: true, attributeFilter: ["class"] });

  btn.addEventListener("click", () => {
    window.scrollTo({ top: 0, behavior: "smooth" });
  });

  updateVisibility();
}

export function initHeader(handlers: SearchHandlers): void {
  renderAccount();
  initSearch(searchInput, suggestEl, handlers);
  initTrendingMarquee();
  initCustomSelects();
  initScrollTop();
  navBus.on("auth:changed", renderAccount);
  navBus.on("nav:main", clearActive);
  chatEvents.on("unread", updateMsgBadge);

  if (homeBtn) {
    homeBtn.addEventListener("click", () => {
      clearActive();
      navBus.emit("nav:main", undefined);
    });
  }
}