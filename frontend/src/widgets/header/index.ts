//frontend\src\widgets\header\index.ts
import { getCurrentUser } from "../../entities/session/model";
import { logout } from "../../features/auth/model";
import { initSearch } from "../../features/search/model";
import type { SearchHandlers } from "../../features/search/model";
import { openAuthModal } from "../../features/auth/ui/auth-modal";
import { chatEvents } from "../../features/messenger/model";
import { navBus } from "../../shared/lib/nav";
import { initCoverFlow } from "../../shared/lib/coverflow";

/**
 * Шапка: блок аккаунта, поиск, живая лента трендов и кастомные выпадающие списки.
 * Поведение при скролле — как в VK Музыка: наверху видна панель навигации,
 * при прокрутке вниз она плавно уходит, а на её месте появляется плавающая
 * плашка «Меню» с выпадающей панелью разделов. На верху страницы всё возвращается.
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
const ICON_MENU = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M4 7h16"/><path d="M4 12h16"/><path d="M4 17h10"/></svg>`;
const ICON_CHEVRON_RIGHT = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 18 6-6-6-6"/></svg>`;

interface NavLinkDef {
  id: string;
  label: string;
  icon: string;
  handler: () => void;
}

// Ссылки навигации — общие для панели в шапке и плавающего меню.
let navLinks: NavLinkDef[] = [];

let menuBtn: HTMLButtonElement | null = null;
let menuPanel: HTMLElement | null = null;
let menuOpen = false;

function makeLinks(): NavLinkDef[] {
  return [
    {
      id: "likes",
      label: "Мне нравится",
      icon: NAV_ICONS.likes,
      handler: () => navBus.emit("nav:likes", undefined),
    },
    {
      id: "wave",
      label: "Волна",
      icon: NAV_ICONS.wave,
      handler: () => navBus.emit("nav:wave", undefined),
    },
    {
      id: "playlists",
      label: "Плейлисты",
      icon: NAV_ICONS.playlists,
      handler: () => navBus.emit("nav:playlists", undefined),
    },
    {
      id: "rooms",
      label: "Комнаты",
      icon: NAV_ICONS.rooms,
      handler: () => navBus.emit("nav:rooms", undefined),
    },
  ];
}

function clearActive(): void {
  document
    .querySelectorAll(".account-link.active, .fm-link.active")
    .forEach((el) => el.classList.remove("active"));
}

function setActiveNav(id: string): void {
  clearActive();
  accountEl.querySelector(`[data-view="${id}"]`)?.classList.add("active");
  menuPanel?.querySelector(`[data-view="${id}"]`)?.classList.add("active");
}

function updateMsgBadge(unread: number): void {
  lastUnread = unread;
  const text = unread > 99 ? "99+" : String(unread);
  const badges = [
    msgBadge,
    menuPanel?.querySelector<HTMLElement>(".fm-msg-badge") ?? null,
  ];
  for (const badge of badges) {
    if (!badge) continue;
    badge.classList.toggle("hidden", unread <= 0);
    badge.textContent = text;
  }
}

function closeFloatingMenu(): void {
  menuOpen = false;
  menuPanel?.classList.add("hidden");
}

function makeDivider(): HTMLElement {
  const divider = document.createElement("div");
  divider.className = "fm-divider";
  return divider;
}

/** Наполняет выпадающую панель «Меню» профилем и разделами навигации. */
function renderFloatingMenu(): void {
  if (!menuPanel) return;
  const activeId =
    menuPanel.querySelector(".fm-link.active")?.getAttribute("data-view") ??
    null;
  menuPanel.innerHTML = "";
  const user = getCurrentUser();
  if (!user) {
    closeFloatingMenu();
    return;
  }

  // Карточка профиля — как в VK Музыка.
  const profileBtn = document.createElement("button");
  profileBtn.type = "button";
  profileBtn.className = "fm-profile";
  profileBtn.setAttribute("data-view", "profile");
  const initial = (user.name.trim()[0] ?? "U").toUpperCase();
  profileBtn.innerHTML = `<span class="account-avatar">${initial}</span><span class="fm-profile-name"></span>${ICON_CHEVRON_RIGHT}`;
  (profileBtn.querySelector(".fm-profile-name") as HTMLElement).textContent =
    user.name;
  profileBtn.addEventListener("click", () => {
    setActiveNav("profile");
    navBus.emit("nav:profile", undefined);
    closeFloatingMenu();
  });
  menuPanel.appendChild(profileBtn);
  menuPanel.appendChild(makeDivider());

  for (const link of navLinks) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "fm-link";
    btn.setAttribute("data-view", link.id);
    btn.innerHTML = `${link.icon}<span class="fm-link-label"></span>`;
    (btn.querySelector(".fm-link-label") as HTMLElement).textContent =
      link.label;
    if (link.id === "messenger") {
      const badge = document.createElement("span");
      badge.className = "msg-badge fm-msg-badge hidden";
      btn.appendChild(badge);
    }
    btn.addEventListener("click", () => {
      setActiveNav(link.id);
      link.handler();
      closeFloatingMenu();
    });
    menuPanel.appendChild(btn);
  }

  const msgBtn = document.createElement("button");
  msgBtn.type = "button";
  msgBtn.className = "fm-link";
  msgBtn.setAttribute("data-view", "messenger");
  msgBtn.innerHTML = `${NAV_ICONS.messenger}<span class="fm-link-label">Сообщения</span>`;
  const menuBadge = document.createElement("span");
  menuBadge.className = "msg-badge fm-msg-badge hidden";
  msgBtn.appendChild(menuBadge);
  msgBtn.addEventListener("click", () => {
    setActiveNav("messenger");
    navBus.emit("nav:messenger", undefined);
    closeFloatingMenu();
  });
  menuPanel.appendChild(msgBtn);

  menuPanel.appendChild(makeDivider());

  const logoutBtn = document.createElement("button");
  logoutBtn.type = "button";
  logoutBtn.className = "fm-link fm-logout";
  logoutBtn.innerHTML = `${NAV_ICONS.logout}<span class="fm-link-label">Выйти</span>`;
  logoutBtn.addEventListener("click", () => {
    closeFloatingMenu();
    void logout();
  });
  menuPanel.appendChild(logoutBtn);

  if (activeId) {
    menuPanel.querySelector(`[data-view="${activeId}"]`)?.classList.add("active");
  }
  updateMsgBadge(lastUnread);
}

/** Создаёт плавающую плашку «Меню» и её выпадающую панель (в body, вне шапки). */
function buildFloatingMenu(): void {
  menuBtn = document.createElement("button");
  menuBtn.type = "button";
  menuBtn.className = "floating-menu-btn";
  menuBtn.setAttribute("aria-label", "Меню");
  menuBtn.innerHTML = `<span>Меню</span>${ICON_MENU}`;
  document.body.appendChild(menuBtn);

  menuPanel = document.createElement("div");
  menuPanel.className = "floating-menu hidden";
  document.body.appendChild(menuPanel);

  menuBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    menuOpen = !menuOpen;
    menuPanel?.classList.toggle("hidden", !menuOpen);
  });

  document.addEventListener("click", (e) => {
    if (!menuOpen || !menuPanel || !menuBtn) return;
    const target = e.target as Node;
    if (!menuPanel.contains(target) && !menuBtn.contains(target)) {
      closeFloatingMenu();
    }
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeFloatingMenu();
  });
}

/**
 * Скрытие шапки при скролле вниз и возврат наверху.
 * Порог — 180px: ниже шапка уезжает и появляется плашка «Меню».
 */
function initScrollHeader(): void {
  let ticking = false;

  const update = () => {
    ticking = false;
    const hidden = window.scrollY > 180;
    const wasHidden = document.body.classList.contains("header-hidden");
    if (hidden === wasHidden) return;
    document.body.classList.toggle("header-hidden", hidden);
    if (!hidden) closeFloatingMenu();
  };

  window.addEventListener(
    "scroll",
    () => {
      if (!ticking) {
        ticking = true;
        requestAnimationFrame(update);
      }
    },
    { passive: true },
  );

  update();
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
    renderFloatingMenu();
    return;
  }

  navLinks = makeLinks();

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

  for (const { id, label, icon, handler } of navLinks) {
    const btn = document.createElement("button");
    btn.className = "account-link";
    btn.setAttribute("data-view", id);
    btn.innerHTML = `${icon}<span>${label}</span>`;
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
  renderFloatingMenu();
}

/**
 * «Сейчас в чарте»: cover flow-лента из верхних треков чарта —
 * три вертикальные карточки, центральная крупнее, как на главной.
 * Карточки клонируются из #chart-grid: клик перебрасывается на исходную.
 */
function initTrendingFeed(): void {
  const chartGrid = document.getElementById("chart-grid");
  const feedEl = document.getElementById("trending-marquee");
  if (!chartGrid || !feedEl) return;

  const build = () => {
    const cards = Array.from(chartGrid.querySelectorAll<HTMLElement>(".card"));
    if (cards.length === 0) return;

    const topCards = cards.slice(0, 12);
    feedEl.innerHTML = `
      <div class="marquee-header">
        <span class="marquee-dot"></span>
        <span class="marquee-label">Сейчас в чарте</span>
      </div>
    `;

    topCards.forEach((srcCard, i) => {
      const img = srcCard.querySelector<HTMLImageElement>(".cover-wrap img");
      const title =
        srcCard.querySelector(".card-title")?.textContent?.trim() ?? "";
      const artist =
        srcCard.querySelector(".card-artist-name")?.textContent?.trim() ??
        srcCard.querySelector(".card-artist")?.textContent?.trim() ??
        "";

      const card = document.createElement("div");
      card.className = "card";
      card.innerHTML = `
        <div class="cover-wrap">
          ${
            img?.src
              ? `<img src="${img.src}" alt="" loading="lazy" />`
              : `<div class="no-cover">♪</div>`
          }
          <span class="badge badge-rank">#${i + 1}</span>
        </div>
        <div class="card-body">
          <div class="card-title"></div>
          <div class="card-artist"></div>
        </div>
      `;
      (card.querySelector(".card-title") as HTMLElement).textContent = title;
      (card.querySelector(".card-artist") as HTMLElement).textContent = artist;
      card.addEventListener("click", () => srcCard.click());
      feedEl.appendChild(card);
    });

    feedEl.classList.remove("hidden");
    // Первый запуск включает cover flow; пересборки ловит его внутренний observer.
    initCoverFlow(feedEl);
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

/** Кнопка «Наверх» — на главной, странице исполнителя и в «Мне нравится». */
function initScrollTop(): void {
  const btn = document.getElementById("scroll-top-btn");
  const views = ["main-view", "artist-view", "likes-view"]
    .map((id) => document.getElementById(id))
    .filter((el): el is HTMLElement => el != null);
  if (!btn || views.length === 0) return;

  const updateVisibility = () => {
    const activeView = views.some((v) => !v.classList.contains("hidden"));
    const scrolled = window.scrollY > 280;
    btn.classList.toggle("visible", activeView && scrolled);
  };

  window.addEventListener("scroll", updateVisibility, { passive: true });

  const observer = new MutationObserver(updateVisibility);
  for (const view of views) {
    observer.observe(view, { attributes: true, attributeFilter: ["class"] });
  }

  btn.addEventListener("click", () => {
    window.scrollTo({ top: 0, behavior: "smooth" });
  });

  updateVisibility();
}

export function initHeader(handlers: SearchHandlers): void {
  renderAccount();
  buildFloatingMenu();
  renderFloatingMenu();
  initScrollHeader();
  initSearch(searchInput, suggestEl, handlers);
  initCustomSelects();
  initScrollTop();
  // Cover flow-лента «Сейчас в чарте» на главной.
  initTrendingFeed();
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