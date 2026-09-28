const grid = document.getElementById("grid");
const chartGrid = document.getElementById("chart-grid");
const statusEl = document.getElementById("status");
const panel = document.getElementById("panel");
const panelCover = document.getElementById("panel-cover");
const panelTitle = document.getElementById("panel-title");
const panelArtist = document.getElementById("panel-artist");
const panelState = document.getElementById("panel-state");
const lyricsEl = document.getElementById("lyrics");
const playBtn = document.getElementById("play-btn");
const audio = document.getElementById("audio");

let syncedLines = []; // [{ time: секунды, text }]
let refDuration = null; // длительность эталонной записи LRCLIB (сек)
let lyricOffset = 0; // сдвиг таймкодов под фактическое аудио (сек)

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
        <div class="card-artist">${photo}${track.artist}</div>
        <div class="card-meta">
          ${track.album ?? ""}${track.date ? ` · ${track.date.slice(0, 4)}` : ""}
          ${track.durationMs ? ` · ${formatDuration(track.durationMs)}` : ""}
        </div>
      </div>`;
    card.addEventListener("click", () => selectTrack(track));
    container.appendChild(card);
  }
}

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
  }
});

audio.addEventListener("timeupdate", () => {
  if (syncedLines.length === 0) return;
  const t = audio.currentTime - lyricOffset;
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
});

loadTracks();
