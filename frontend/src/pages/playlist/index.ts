//frontend\src\pages\playlist\index.ts
import { showView } from "../../app/router";
import { playlistApi } from "../../entities/playlist/api";
import { userApi } from "../../entities/user/api";
import { confirmDialog } from "../../shared/ui/dialog";
import type {
  FriendEntry,
  PlaylistMember,
  PlaylistTrackRow,
  Track,
} from "../../shared/api/types";
import { formatDuration } from "../../shared/lib/format";
import { selectTrack } from "../../widgets/player";

/**
 * Страница плейлиста: треки (удаление — по праву canRemove),
 * владельцу — блок участников с редактируемыми правами,
 * публичный чужой — readonly-просмотр.
 */

const playlistBackBtn = document.getElementById(
  "playlist-back-btn",
) as HTMLButtonElement;
const playlistTitleEl = document.getElementById(
  "playlist-title",
) as HTMLElement;
const playlistStatus = document.getElementById(
  "playlist-status",
) as HTMLElement;
const playlistTracksEl = document.getElementById(
  "playlist-tracks",
) as HTMLElement;
const playlistShareBtn = document.getElementById(
  "playlist-share-btn",
) as HTMLButtonElement;
const membersBlock = document.getElementById("playlist-members") as HTMLElement;
const membersList = document.getElementById(
  "playlist-members-list",
) as HTMLElement;
const memberSelect = document.getElementById(
  "playlist-member-select",
) as HTMLSelectElement;
const memberCanAdd = document.getElementById(
  "member-can-add",
) as HTMLInputElement;
const memberCanRemove = document.getElementById(
  "member-can-remove",
) as HTMLInputElement;
const memberAddBtn = document.getElementById(
  "playlist-member-add-btn",
) as HTMLButtonElement;
const memberError = document.getElementById(
  "playlist-member-error",
) as HTMLElement;

let currentPlaylistId: number | null = null;

const ICON_CLOSE = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>`;
const ICON_SHARE = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><path d="m8.59 13.51 6.83 3.98"/><path d="m15.41 6.51-6.82 3.98"/></svg>`;
const ICON_PUBLIC = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20"/><path d="M2 12h20"/></svg>`;

function renderPlaylistShareBtn(isPublic: boolean): void {
  playlistShareBtn.classList.add("btn-with-icon");
  playlistShareBtn.classList.toggle("shared", isPublic);
  playlistShareBtn.innerHTML = isPublic
    ? `${ICON_PUBLIC}<span>Публичный</span>`
    : `${ICON_SHARE}<span>Поделиться</span>`;
  playlistShareBtn.title = isPublic
    ? "Нажмите, чтобы сделать плейлист приватным"
    : "Открыть доступ друзьям";
}

/** Строка трека: номер, название, исполнитель, длительность. */
function buildTrackRow(
  row: PlaylistTrackRow,
  index: number,
  queue: Track[],
  queueLabel: string,
): HTMLElement {
  const el = document.createElement("div");
  el.className = "track-row";
  el.innerHTML = `
    <span class="track-num">${index + 1}</span>
    <span class="track-name" title="${row.track.title}">${row.track.title}</span>
    <span class="track-album" title="${row.track.artist}">${row.track.artist}</span>
    <span class="track-dur">${formatDuration(row.track.durationMs)}</span>`;
  el.addEventListener("click", () =>
    selectTrack(row.track, { queue, queueIndex: index, queueLabel }),
  );
  return el;
}

export async function openPlaylist(id: number): Promise<void> {
  showView("playlist-view");
  playlistTitleEl.textContent = "…";
  playlistStatus.classList.remove("hidden");
  playlistStatus.textContent = "Загружаю…";
  playlistTracksEl.innerHTML = "";
  membersBlock.classList.add("hidden");
  try {
    const pl = await playlistApi.get(id);
    currentPlaylistId = pl.id;
    playlistTitleEl.textContent = pl.name;
    playlistStatus.classList.add("hidden");

    const isOwner = pl.role === "owner";
    playlistShareBtn.classList.toggle("hidden", !isOwner);
    if (isOwner) {
      let isPublic = Boolean(pl.isPublic);
      renderPlaylistShareBtn(isPublic);
      playlistShareBtn.onclick = async () => {
        const next = !isPublic;
        playlistShareBtn.disabled = true;
        try {
          await playlistApi.setPublic(pl.id, next);
          isPublic = next;
          pl.isPublic = next;
          renderPlaylistShareBtn(isPublic);
        } catch {
          // оставляем текущее состояние при ошибке сети
        } finally {
          playlistShareBtn.disabled = false;
        }
      };
    }

    if (pl.tracks.length === 0) {
      playlistStatus.classList.remove("hidden");
      playlistStatus.textContent = "В плейлисте пока нет треков";
    } else {
      const queue = pl.tracks.map((row) => row.track);
      pl.tracks.forEach((row, i) => {
        const el = buildTrackRow(row, i, queue, pl.name);
        if (pl.canRemove) {
          const del = document.createElement("button");
          del.className = "track-del";
          del.innerHTML = ICON_CLOSE;
          del.title = "Убрать из плейлиста";
          del.addEventListener("click", async (e) => {
            e.stopPropagation();
            await playlistApi.removeTrack(pl.id, row.trackId).catch(() => {});
            el.remove();
          });
          el.appendChild(del);
        }
        playlistTracksEl.appendChild(el);
      });
    }

    if (isOwner) {
      membersBlock.classList.remove("hidden");
      void loadMembers(pl.id);
    }
  } catch (err) {
    playlistStatus.textContent = `Ошибка: ${err instanceof Error ? err.message : String(err)}`;
  }
}

/** Readonly-просмотр чужого публичного плейлиста. */
export async function openSharedPlaylist(
  id: number,
  name: string,
): Promise<void> {
  showView("playlist-view");
  currentPlaylistId = null;
  playlistTitleEl.textContent = name;
  playlistStatus.classList.remove("hidden");
  playlistStatus.textContent = "Загружаю…";
  playlistTracksEl.innerHTML = "";
  playlistShareBtn.classList.add("hidden");
  membersBlock.classList.add("hidden");
  try {
    const pl = await playlistApi.get(id);
    playlistStatus.classList.add("hidden");
    if (pl.tracks.length === 0) {
      playlistStatus.classList.remove("hidden");
      playlistStatus.textContent = "В плейлисте пока нет треков";
      return;
    }
    const queue = pl.tracks.map((r) => r.track);
    pl.tracks.forEach((row, i) => {
      playlistTracksEl.appendChild(buildTrackRow(row, i, queue, name));
    });
  } catch (err) {
    playlistTracksEl.innerHTML = `<div class="status">Ошибка: ${err instanceof Error ? err.message : String(err)}</div>`;
  }
}

// --- Участники совместного плейлиста (владелец) ---

async function loadMembers(playlistId: number): Promise<void> {
  membersList.innerHTML = "";
  memberError.classList.add("hidden");
  try {
    const [members, friends] = await Promise.all([
      playlistApi.listMembers(playlistId),
      userApi.getFriends(),
    ]);
    renderMembers(playlistId, members);
    renderMemberSelect(members, friends);
  } catch (err) {
    memberError.textContent = err instanceof Error ? err.message : String(err);
    memberError.classList.remove("hidden");
  }
}

function buildRightCheckbox(
  label: string,
  checked: boolean,
  onChange: (checked: boolean) => Promise<void>,
): HTMLLabelElement {
  const el = document.createElement("label");
  el.className = "member-right";
  const box = document.createElement("input");
  box.type = "checkbox";
  box.checked = checked;
  box.addEventListener("change", async () => {
    box.disabled = true;
    try {
      await onChange(box.checked);
    } catch {
      box.checked = !box.checked;
    } finally {
      box.disabled = false;
    }
  });
  el.append(box, document.createTextNode(label));
  return el;
}


function renderMembers(playlistId: number, members: PlaylistMember[]): void {
  membersList.innerHTML = "";
  if (members.length === 0) {
    membersList.innerHTML = `<div class="status">Пока только вы — добавьте друзей</div>`;
    return;
  }
  for (const m of members) {
    const row = document.createElement("div");
    row.className = "playlist-row";
    const name = document.createElement("span");
    name.className = "playlist-name";
    name.textContent = m.name;
    const rights = document.createElement("div");
    rights.className = "member-rights";
    rights.append(
      buildRightCheckbox("добавление", m.canAdd, async (checked) => {
        await playlistApi.updateMember(playlistId, m.userId, {
          canAdd: checked,
          canRemove: m.canRemove,
        });
        m.canAdd = checked;
      }),
      buildRightCheckbox("удаление", m.canRemove, async (checked) => {
        await playlistApi.updateMember(playlistId, m.userId, {
          canAdd: m.canAdd,
          canRemove: checked,
        });
        m.canRemove = checked;
      }),
    );
    const del = document.createElement("button");
    del.className = "playlist-del";
    del.innerHTML = ICON_CLOSE;
    del.title = "Убрать участника";
    del.addEventListener("click", () => {
      void confirmDialog(`Убрать ${m.name} из участников плейлиста?`).then(
        async (confirmed) => {
          if (!confirmed) return;
          await playlistApi.removeMember(playlistId, m.userId).catch(() => {});
          void loadMembers(playlistId);
        },
      );
    });
    row.append(name, rights, del);
    membersList.appendChild(row);
  }
}

/** В селект — только друзья, ещё не добавленные в участники. */
function renderMemberSelect(
  members: PlaylistMember[],
  friends: FriendEntry[],
): void {
  const memberIds = new Set(members.map((m) => m.userId));
  const candidates = friends.filter((f) => !memberIds.has(f.id));
  memberSelect.innerHTML = "";
  if (candidates.length === 0) {
    const opt = document.createElement("option");
    opt.value = "";
    opt.textContent = "Все друзья уже добавлены";
    memberSelect.appendChild(opt);
    return;
  }
  for (const f of candidates) {
    const opt = document.createElement("option");
    opt.value = String(f.id);
    opt.textContent = f.name;
    memberSelect.appendChild(opt);
  }
}

export function initPlaylistPage(): void {
  playlistBackBtn.addEventListener("click", () => showView("playlists-view"));
  memberAddBtn.addEventListener("click", async () => {
    const userId = Number(memberSelect.value);
    if (!currentPlaylistId || !userId) return;
    memberError.classList.add("hidden");
    memberAddBtn.disabled = true;
    try {
      await playlistApi.addMember(currentPlaylistId, userId, {
        canAdd: memberCanAdd.checked,
        canRemove: memberCanRemove.checked,
      });
      await loadMembers(currentPlaylistId);
    } catch (err) {
      memberError.textContent = err instanceof Error ? err.message : String(err);
      memberError.classList.remove("hidden");
    } finally {
      memberAddBtn.disabled = false;
    }
  });
}