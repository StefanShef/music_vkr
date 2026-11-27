import { navBus } from "../../../shared/lib/nav";
import type { ProfileData } from "../../../shared/api/types";

/** Общий блок профиля: статистика, любимые исполнители, публичные плейлисты.
 *  Используется страницами «Мой профиль» и «Друг». */

export interface ProfileDataEls {
  stats: HTMLElement;
  artistsTitle: HTMLElement;
  artists: HTMLElement;
  playlistsTitle: HTMLElement;
  playlists: HTMLElement;
}

export function renderProfileData(data: ProfileData, els: ProfileDataEls): void {
  const { stats } = data;
  const cards: [string, number][] = [
    ["Минут за неделю", stats.weekMinutes],
    ["Минут всего", stats.totalMinutes],
    ["Лайков", stats.likesCount],
    ["Друзей", stats.friendsCount],
  ];
  els.stats.innerHTML = cards
    .map(
      ([label, v]) =>
        `<div class="stat-card"><div class="stat-value">${v}</div><div class="stat-label">${label}</div></div>`,
    )
    .join("");

  if (stats.topArtists.length > 0) {
    els.artistsTitle.classList.remove("hidden");
    els.artists.innerHTML = "";
    for (const a of stats.topArtists) {
      const chip = document.createElement("button");
      chip.className = "artist-chip";
      if (a.photo) {
        const img = document.createElement("img");
        img.className = "artist-chip-photo";
        img.src = a.photo;
        img.alt = "";
        chip.appendChild(img);
      }
      const label = document.createElement("span");
      label.textContent = `${a.artist} · ${a.minutes} мин`;
      chip.appendChild(label);
      chip.addEventListener("click", () =>
        navBus.emit("open-artist", { name: a.artist }),
      );
      els.artists.appendChild(chip);
    }
  }

  if (data.publicPlaylists.length > 0) {
    els.playlistsTitle.classList.remove("hidden");
    els.playlists.innerHTML = "";
    for (const pl of data.publicPlaylists) {
      const card = document.createElement("div");
      card.className = "card";
      card.innerHTML = `<div class="card-body"><div class="card-title">${pl.name}</div><div class="card-meta">${pl.trackCount} треков</div></div>`;
      card.addEventListener("click", () =>
        navBus.emit("open-shared-playlist", { id: pl.id, name: pl.name }),
      );
      els.playlists.appendChild(card);
    }
  }
}
