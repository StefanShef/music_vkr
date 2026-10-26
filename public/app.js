const grid = document.getElementById("grid");
const chartGrid = document.getElementById("chart-grid");
const statusEl = document.getElementById("status");
const searchInput = document.getElementById("search-input");
const suggestEl = document.getElementById("suggest");
const searchTitle = document.getElementById("search-title");
const searchGrid = document.getElementById("search-grid");
const mainView = document.getElementById("main-view");
const artistView = document.getElementById("artist-view");
const backBtn = document.getElementById("back-btn");
const artistPhotoEl = document.getElementById("artist-photo");
const artistNameEl = document.getElementById("artist-name");
const artistStatus = document.getElementById("artist-status");
const artistAlbumsTitle = document.getElementById("artist-albums-title");
const artistAlbumsGrid = document.getElementById("artist-albums");
const artistTracksTitle = document.getElementById("artist-tracks-title");
const artistTracksGrid = document.getElementById("artist-tracks");
const albumView = document.getElementById("album-view");
const albumBackBtn = document.getElementById("album-back-btn");
const albumCoverEl = document.getElementById("album-cover");
const albumTitleEl = document.getElementById("album-title");
const albumMetaEl = document.getElementById("album-meta");
const albumStatus = document.getElementById("album-status");
const albumTracksEl = document.getElementById("album-tracks");

let currentArtist = null; // { name, data } — кэш для возврата со страницы альбома
const panel = document.getElementById("panel");
const panelCover = document.getElementById("panel-cover");
const panelTitle = document.getElementById("panel-title");
const panelArtist = document.getElementById("panel-artist");
const panelState = document.getElementById("panel-state");
const lyricsEl = document.getElementById("lyrics");
const playBtn = document.getElementById("play-btn");
const syncMinusBtn = document.getElementById("sync-minus");
const syncPlusBtn = document.getElementById("sync-plus");
const syncValueEl = document.getElementById("sync-value");
const audio = document.getElementById("audio");

let syncedLines = []; // [{ time: секунды, text }]
let refDuration = null; // длительность эталонной записи LRCLIB (сек)
let lyricOffset = 0; // автоматический сдвиг таймкодов (по разнице длительностей)
let manualOffset = 0; // ручная подстройка синхронизации (кнопки −/+)
let currentTrackKey = null; // ключ для запоминания manualOffset в localStorage

// --- Утилиты ---

function formatDuration(ms) {
  if (!ms) return "";
  const total = Math.round(ms / 1000);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

function parseLrc(lrc) {
  const lines = [];
  for (const raw of lrc.split("\n")) {
    const match = raw.match(/^\[(\d+):(\d+(?:\.\d+)?)\]\s*(.*)$/);
    if (match) {
      lines.push({
        time: Number(match[1]) * 60 + Number(match[2]),
        text: match[3] || "♪",
      });
    }
  }
  return lines.sort((a, b) => a.time - b.time);
}

// --- Загрузка списка треков ---

async function loadTracks() {
  // Чарт и MusicBrainz грузим параллельно — это независимые API.
  const [chartRes, tracksRes] = await Promise.allSettled([
    fetch("/api/chart").then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`)))),
    fetch("/api/tracks").then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`)))),
  ]);

  statusEl.classList.add("hidden");

  if (chartRes.status === "fulfilled") {
    renderCards(chartGrid, chartRes.value);
  }
  if (tracksRes.status === "fulfilled") {
    renderCards(grid, tracksRes.value);
  }
  if (chartRes.status === "rejected" && tracksRes.status === "rejected") {
    statusEl.classList.remove("hidden");
    statusEl.textContent = "Ошибка загрузки треков";
  }
}

function renderCards(container, tracks) {
  container.innerHTML = "";
  for (const track of tracks) {
    const card = document.createElement("div");
    card.className = "card";

    const cover = track.coverUrl
      ? `<img src="${track.coverUrl}" alt="Обложка" loading="lazy" />`
      : `<div class="no-cover">Нет обложки</div>`;
    const badge = track.coverSource
      ? `<span class="badge badge-${track.coverSource}">${track.coverSource === "caa" ? "CAA" : "Deezer"}</span>`
      : "";
    const rank = track.rank ? `<span class="badge badge-rank">#${track.rank}</span>` : "";
    const photo = track.artistPhoto
      ? `<img class="artist-photo" src="${track.artistPhoto}" alt="${track.artist}" />`
      : "";

    card.innerHTML = `
      <div class="cover-wrap">${cover}${badge}${rank}</div>
      <div class="card-body">
        <div class="card-title" title="${track.title}">${track.title}</div>
        <div class="card-artist">${photo}<span class="card-artist-name">${track.artist}</span></div>
        <div class="card-meta">
          ${track.album ?? ""}${track.date ? ` · ${track.date.slice(0, 4)}` : ""}
          ${track.durationMs ? ` · ${formatDuration(track.durationMs)}` : ""}
        </div>
      </div>`;
    card.addEventListener("click", () => selectTrack(track));
    // Клик по имени исполнителя — на его страницу, не открывая трек.
    card.querySelector(".card-artist-name").addEventListener("click", (e) => {
      e.stopPropagation();
      openArtist(track.artist);
    });
    container.appendChild(card);
  }
}

// --- Страница исполнителя ---

function renderAlbums(container, albums) {
  container.innerHTML = "";
  for (const album of albums) {
    const card = document.createElement("div");
    card.className = "card";
    const cover = album.coverUrl
      ? `<img src="${album.coverUrl}" alt="Обложка" loading="lazy" />`
      : `<div class="no-cover">…</div>`;
    const badge = album.coverSource
      ? `<span class="badge badge-${album.coverSource}">${album.coverSource === "caa" ? "CAA" : "Deezer"}</span>`
      : "";
    card.innerHTML = `
      <div class="cover-wrap">${cover}${badge}</div>
      <div class="card-body">
        <div class="card-title" title="${album.title}">${album.title}</div>
        <div class="card-meta">${album.date ? album.date.slice(0, 4) : ""}</div>
      </div>`;
    card.addEventListener("click", () => openAlbum(album));
    container.appendChild(card);
    // Обложки альбомов MusicBrainz резолвятся лениво, по одной,
    // чтобы страница исполнителя открывалась быстро.
    if (!album.coverUrl && album.mbid) {
      loadLazyCover(album, card);
    }
  }
}

async function loadLazyCover(album, card) {
  try {
    const params = new URLSearchParams({
      rgid: album.mbid,
      artist: currentArtist?.name ?? "",
      album: album.title,
    });
    const res = await fetch(`/api/cover?${params}`);
    const data = await res.json();
    if (!data.coverUrl) {
      card.querySelector(".no-cover").textContent = "Нет обложки";
      return;
    }
    album.coverUrl = data.coverUrl;
    album.coverSource = data.coverSource;
    const wrap = card.querySelector(".cover-wrap");
    wrap.querySelector(".no-cover")?.remove();
    const img = document.createElement("img");
    img.src = data.coverUrl;
    img.alt = "Обложка";
    img.loading = "lazy";
    wrap.prepend(img);
    if (data.coverSource) {
      const badge = document.createElement("span");
      badge.className = `badge badge-${data.coverSource}`;
      badge.textContent = data.coverSource === "caa" ? "CAA" : "Deezer";
      wrap.appendChild(badge);
    }
  } catch {
    card.querySelector(".no-cover")?.replaceChildren("Нет обложки");
  }
}

// Листинг треков строками: позиция/номер, название, альбом, длительность.
// Клик по строке — тот же сценарий, что у карточки: текст + скачивание + play.
function renderTrackRows(container, tracks, { showAlbum = false } = {}) {
  container.innerHTML = "";
  tracks.forEach((track, i) => {
    const row = document.createElement("div");
    row.className = "track-row";
    row.innerHTML = `
      <span class="track-num">${track.position ?? i + 1}</span>
      <span class="track-name" title="${track.title}">${track.title}</span>
      ${showAlbum ? `<span class="track-album" title="${track.album ?? ""}">${track.album ?? ""}</span>` : ""}
      <span class="track-dur">${formatDuration(track.durationMs)}</span>`;
    row.addEventListener("click", () => selectTrack(track));
    container.appendChild(row);
  });
}

function showArtistView(data) {
  artistNameEl.textContent = data.name;
  artistPhotoEl.style.visibility = data.photo ? "visible" : "hidden";
  if (data.photo) artistPhotoEl.src = data.photo;
  artistStatus.classList.add("hidden");

  if (data.albums.length > 0) {
    artistAlbumsTitle.classList.remove("hidden");
    renderAlbums(artistAlbumsGrid, data.albums);
  }
  if (data.tracks.length > 0) {
    artistTracksTitle.textContent = `Все треки (${data.tracks.length})`;
    artistTracksTitle.classList.remove("hidden");
    renderTrackRows(artistTracksGrid, data.tracks, { showAlbum: true });
  }
  if (data.albums.length === 0 && data.tracks.length === 0) {
    artistStatus.classList.remove("hidden");
    artistStatus.textContent = "Ничего не найдено";
  }
}

async function openArtist(name) {
  mainView.classList.add("hidden");
  albumView.classList.add("hidden");
  artistView.classList.remove("hidden");
  window.scrollTo(0, 0);

  artistNameEl.textContent = name;
  artistPhotoEl.style.visibility = "hidden";
  artistStatus.classList.remove("hidden");
  artistStatus.textContent = "Загружаю исполнителя…";
  artistAlbumsTitle.classList.add("hidden");
  artistTracksTitle.classList.add("hidden");
  artistAlbumsGrid.innerHTML = "";
  artistTracksGrid.innerHTML = "";

  try {
    const res = await fetch(`/api/artist?name=${encodeURIComponent(name)}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    currentArtist = { name: data.name, data };
    showArtistView(data);
  } catch (err) {
    artistStatus.classList.remove("hidden");
    artistStatus.textContent = `Ошибка загрузки исполнителя: ${err.message}`;
  }
}

backBtn.addEventListener("click", () => {
  artistView.classList.add("hidden");
  mainView.classList.remove("hidden");
});

// --- Страница альбома ---

async function openAlbum(album) {
  artistView.classList.add("hidden");
  albumView.classList.remove("hidden");
  window.scrollTo(0, 0);

  albumTitleEl.textContent = album.title;
  albumMetaEl.textContent = [currentArtist?.name, album.date?.slice(0, 4)].filter(Boolean).join(" · ");
  albumCoverEl.style.visibility = album.coverUrl ? "visible" : "hidden";
  if (album.coverUrl) albumCoverEl.src = album.coverUrl;
  albumStatus.classList.remove("hidden");
  albumStatus.textContent = "Загружаю альбом…";
  albumTracksEl.innerHTML = "";

  try {
    const params = new URLSearchParams({ artist: currentArtist?.name ?? "" });
    if (album.mbid) params.set("rgid", album.mbid);
    else if (album.deezerId) params.set("deezer", album.deezerId);
    const res = await fetch(`/api/album?${params}`);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);

    albumStatus.classList.add("hidden");
    if (data.coverUrl) {
      albumCoverEl.src = data.coverUrl;
      albumCoverEl.style.visibility = "visible";
    }
    albumTitleEl.textContent = data.title;
    // Трекам подставляем обложку альбома и имя исполнителя — для панели плеера.
    const tracks = data.tracks.map((t) => ({
      ...t,
      artist: t.artist ?? data.artist ?? currentArtist?.name,
      coverUrl: data.coverUrl,
    }));
    renderTrackRows(albumTracksEl, tracks);
  } catch (err) {
    albumStatus.classList.remove("hidden");
    albumStatus.textContent = `Ошибка загрузки альбома: ${err.message}`;
  }
}

albumBackBtn.addEventListener("click", () => {
  albumView.classList.add("hidden");
  artistView.classList.remove("hidden");
  // Данные исполнителя закэшированы — возврат мгновенный.
  if (currentArtist) showArtistView(currentArtist.data);
});

// --- Выбор трека: текст + скачивание + воспроизведение ---

async function selectTrack(track) {
  panel.classList.remove("hidden");
  panelCover.src = track.coverUrl || "";
  panelTitle.textContent = track.title;
  panelArtist.textContent = track.artist;
  panelState.textContent = "Загружаю текст…";
  lyricsEl.innerHTML = "";
  syncedLines = [];
  refDuration = null;
  lyricOffset = 0;
  // Ручная подстройка запоминается для каждого трека отдельно.
  currentTrackKey = `syncOffset:${track.artist} - ${track.title}`;
  manualOffset = Number(localStorage.getItem(currentTrackKey)) || 0;
  updateSyncLabel();
  playBtn.disabled = true;

  loadLyrics(track);
  downloadAndPlay(track);
}

async function loadLyrics(track) {
  try {
    const params = new URLSearchParams({ artist: track.artist, track: track.title });
    if (track.durationMs) params.set("duration", track.durationMs);
    const res = await fetch(`/api/lyrics?${params}`);
    const data = await res.json();
    refDuration = data.refDuration ?? null;

    if (data.synced) {
      syncedLines = parseLrc(data.synced);
      lyricsEl.innerHTML = syncedLines.map((l, i) => `<p data-line="${i}">${l.text}</p>`).join("");
      panelState.textContent = "Текст синхронизирован · скачиваю аудио…";
    } else if (data.plain) {
      lyricsEl.innerHTML = data.plain.split("\n").map((l) => `<p>${l || "&nbsp;"}</p>`).join("");
      panelState.textContent = "Текст без синхронизации · скачиваю аудио…";
    } else {
      lyricsEl.innerHTML = `<p class="muted">${data.instrumental ? "Инструментал" : "Текст не найден"}</p>`;
      panelState.textContent = "Скачиваю аудио…";
    }
  } catch {
    lyricsEl.innerHTML = `<p class="muted">Не удалось загрузить текст</p>`;
  }
}

async function downloadAndPlay(track) {
  try {
    const res = await fetch("/api/download", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: track.title, artist: track.artist }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);

    audio.src = data.audioUrl;
    playBtn.disabled = false;
    panelState.textContent = "";
    await audio.play();
  } catch (err) {
    panelState.textContent = `Аудио: ${err.message}`;
  }
}

// --- Плеер: play/pause + подсветка синхронного текста ---

playBtn.addEventListener("click", () => {
  if (audio.paused) audio.play();
  else audio.pause();
});

audio.addEventListener("play", () => (playBtn.textContent = "⏸"));
audio.addEventListener("pause", () => (playBtn.textContent = "▶"));

// Когда известна фактическая длительность скачанного аудио, вычисляем
// сдвиг: таймкоды LRCLIB привязаны к каноничной записи, а версия с
// YouTube Music может иметь другое интро/аутро.
audio.addEventListener("loadedmetadata", () => {
  if (refDuration && Number.isFinite(audio.duration)) {
    const diff = audio.duration - refDuration;
    // Корректируем только правдоподобный сдвиг (до 15 с), иначе считаем нулевым.
    lyricOffset = Math.abs(diff) <= 15 ? diff : 0;
    updateSyncLabel();
  }
});

// --- Ручная подстройка синхронизации текста ---
// «+» — показывать строки позже (если текст забегает вперёд),
// «−» — раньше. Шаг 0.5 с; значение сохраняется per трек.

function updateSyncLabel() {
  syncValueEl.textContent = `${(lyricOffset + manualOffset).toFixed(1)}с`;
}

function adjustManualOffset(delta) {
  manualOffset = Math.round((manualOffset + delta) * 10) / 10;
  if (currentTrackKey) {
    localStorage.setItem(currentTrackKey, String(manualOffset));
  }
  updateSyncLabel();
  updateHighlight();
}

syncMinusBtn.addEventListener("click", () => adjustManualOffset(-0.5));
syncPlusBtn.addEventListener("click", () => adjustManualOffset(0.5));

function updateHighlight() {
  if (syncedLines.length === 0) return;
  const t = audio.currentTime - lyricOffset - manualOffset;
  let active = -1;
  for (let i = 0; i < syncedLines.length; i++) {
    if (syncedLines[i].time <= t) active = i;
    else break;
  }
  lyricsEl.querySelectorAll("p.active").forEach((p) => p.classList.remove("active"));
  if (active >= 0) {
    const el = lyricsEl.querySelector(`p[data-line="${active}"]`);
    el?.classList.add("active");
    el?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }
}

audio.addEventListener("timeupdate", updateHighlight);

// --- Поиск: подсказки при вводе + результаты ---

let suggestTimer = null;
let suggestSeq = 0; // защита от гонки: поздний ответ не перекроет свежий

function hideSuggest() {
  suggestEl.classList.add("hidden");
  suggestEl.innerHTML = "";
}

function renderSuggest(items) {
  suggestEl.innerHTML = "";
  if (items.length === 0) {
    hideSuggest();
    return;
  }
  for (const item of items) {
    const el = document.createElement("div");
    el.className = "suggest-item";
    el.textContent = `${item.title} — ${item.artist}`;
    // mousedown, а не click: срабатывает до blur у input
    el.addEventListener("mousedown", () => {
      searchInput.value = item.title;
      hideSuggest();
      runSearch(item.title);
    });
    suggestEl.appendChild(el);
  }
  suggestEl.classList.remove("hidden");
}

searchInput.addEventListener("input", () => {
  clearTimeout(suggestTimer);
  const q = searchInput.value.trim();
  if (q.length < 2) {
    hideSuggest();
    return;
  }
  suggestTimer = setTimeout(async () => {
    const seq = ++suggestSeq;
    try {
      const res = await fetch(`/api/search/suggest?q=${encodeURIComponent(q)}`);
      const items = await res.json();
      if (seq === suggestSeq && document.activeElement === searchInput) {
        renderSuggest(items);
      }
    } catch {
      /* подсказки опциональны — молча пропускаем */
    }
  }, 300);
});

searchInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    hideSuggest();
    runSearch(searchInput.value.trim());
  } else if (e.key === "Escape") {
    hideSuggest();
  }
});

searchInput.addEventListener("blur", () => setTimeout(hideSuggest, 150));

async function runSearch(q) {
  if (!q) return;
  searchTitle.classList.remove("hidden");
  searchTitle.textContent = `Результаты поиска: «${q}»`;
  searchGrid.innerHTML = `<div class="status">Ищу…</div>`;
  try {
    const res = await fetch(`/api/search?q=${encodeURIComponent(q)}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const tracks = await res.json();
    if (tracks.length === 0) {
      searchGrid.innerHTML = `<div class="status">Ничего не найдено</div>`;
    } else {
      renderCards(searchGrid, tracks);
    }
  } catch (err) {
    searchGrid.innerHTML = `<div class="status">Ошибка поиска: ${err.message}</div>`;
  }
}

loadTracks();
