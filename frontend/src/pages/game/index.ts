import { isViewVisible, showView } from "../../app/router";
import { roomApi } from "../../entities/room/api";
import { initGameSuggest } from "../../features/game-guess/model";
import type { RoomDetails, SongResult } from "../../shared/api/types";
import { formatGameTime } from "../../shared/lib/format";
import { normGuess } from "../../shared/lib/norm";
import { navBus } from "../../shared/lib/nav";
import { renderSongResults } from "../../shared/ui/song-results";
import { pauseMainAudio } from "../../widgets/player";

/**
 * Игра «Угадай мелодию»: 20-секундные отрывки, таймер идёт,
 * пока играет клип; пробел — остановить и угадать.
 * Визуал — в стиле songtrivia: сегментный прогресс, waveform, акцент в палитре сайта.
 */

const gameCounter = document.getElementById("game-counter") as HTMLElement;
const gameTimer = document.getElementById("game-timer") as HTMLElement;
const gameProgress = document.getElementById("game-progress") as HTMLElement;
const gamePlayArea = document.getElementById("game-play-area") as HTMLElement;
const gameResults = document.getElementById("game-results") as HTMLElement;
const gameWave = document.getElementById("game-wave") as HTMLElement;
const gamePlaypause = document.getElementById(
  "game-playpause",
) as HTMLButtonElement;
const gameStatus = document.getElementById("game-status") as HTMLElement;
const gameGuess = document.getElementById("game-guess") as HTMLElement;
const gameInput = document.getElementById("game-input") as HTMLInputElement;
const gameSuggest = document.getElementById("game-suggest") as HTMLElement;
const gameDontKnowBtn = document.getElementById(
  "game-dontknow",
) as HTMLButtonElement;
const gameAudio = document.getElementById("game-audio") as HTMLAudioElement;

const ICON_PLAY = `<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5.14v14l11-7-11-7z"/></svg>`;
const ICON_PAUSE = `<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M7 5h4v14H7zM13 5h4v14h-4z"/></svg>`;

interface GameState {
  roomId: number;
  tracks: { title: string; artist: string }[];
  index: number;
  guessed: number;
  missed: number;
  elapsedMs: number;
  /** elapsedMs в момент старта текущего клипа — для времени на угадывание. */
  songStartMs: number;
  results: SongResult[];
  timerId: ReturnType<typeof setInterval> | null;
  awaitingGuess: boolean;
}

let game: GameState | null = null;

/** Статичная «звуковая волна»: детерминированный узор высот. */
function buildWave(container: HTMLElement, bars: number): void {
  container.innerHTML = "";
  for (let i = 0; i < bars; i += 1) {
    const bar = document.createElement("span");
    bar.className = "wf-bar";
    const h = 12 + Math.round(44 * Math.abs(Math.sin(i * 1.7) * Math.cos(i * 0.6)));
    bar.style.height = `${h}%`;
    bar.style.animationDelay = `${(i % 12) * 0.07}s`;
    container.appendChild(bar);
  }
}

function buildProgress(count: number): void {
  gameProgress.innerHTML = "";
  for (let i = 0; i < count; i += 1) {
    const seg = document.createElement("span");
    seg.className = "gp-seg";
    gameProgress.appendChild(seg);
  }
}

function updateProgress(): void {
  if (!game) return;
  [...gameProgress.children].forEach((seg, i) => {
    seg.classList.toggle("done", i < game!.index);
    seg.classList.toggle("active", i === game!.index);
  });
}

/** Тасование Фишера — Йетса: честный случайный порядок треков. */
function shuffle<T>(items: T[]): T[] {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function startGame(room: RoomDetails): void {
  pauseMainAudio(); // основной плеер тишит, чтобы не мешать
  game = {
    roomId: room.id,
    tracks: shuffle(room.tracks),
    index: -1,
    guessed: 0,
    missed: 0,
    elapsedMs: 0,
    songStartMs: 0,
    results: [],
    timerId: null,
    awaitingGuess: false,
  };
  gameTimer.textContent = "0:00";
  gameResults.classList.add("hidden");
  gameResults.innerHTML = "";
  gamePlayArea.classList.remove("hidden");
  buildWave(gameWave, 48);
  buildProgress(room.tracks.length);
  showView("game-view");
  void nextClip();
}

function stopGame(): void {
  if (!game) return;
  stopTimer();
  gameAudio.pause();
  game = null;
}

function startTimer(): void {
  if (!game || game.timerId) return;
  game.timerId = setInterval(() => {
    if (!game) return;
    game.elapsedMs += 250;
    gameTimer.textContent = formatGameTime(game.elapsedMs);
  }, 250);
}

function stopTimer(): void {
  if (game?.timerId) clearInterval(game.timerId);
  if (game) game.timerId = null;
}

async function nextClip(): Promise<void> {
  if (!game) return;
  game.index += 1;
  updateProgress();
  if (game.index >= game.tracks.length) {
    await finishGame();
    return;
  }
  const track = game.tracks[game.index];
  game.awaitingGuess = false;
  gameGuess.classList.add("hidden");
  gameInput.value = "";
  gameCounter.textContent = `Песня ${game.index + 1} / ${game.tracks.length}`;
  gameStatus.textContent = "Загружаю отрывок…";
  try {
    const { clipUrl } = await roomApi.clip(game.roomId, track);
    gameStatus.textContent = "Слушайте! Пробел — угадать.";
    gameAudio.src = clipUrl;
    await gameAudio.play();
    game.songStartMs = game.elapsedMs; // отсечка времени на угадывание
  } catch (err) {
    gameStatus.textContent = `Ошибка: ${err instanceof Error ? err.message : String(err)}; пропускаю`;
    setTimeout(() => void nextClip(), 1500);
  }
}

function beginGuess(): void {
  if (!game || game.awaitingGuess) return;
  game.awaitingGuess = true;
  gameAudio.pause();
  gameGuess.classList.remove("hidden");
  gameInput.focus();
}

function tryGuess(title: string, artist: string): void {
  if (!game) return;
  const track = game.tracks[game.index];
  if (
    normGuess(title) === normGuess(track.title) ||
    normGuess(artist) === normGuess(track.artist)
  ) {
    game.guessed += 1;
    // Время на угадывание — только пока играл клип (таймер на паузе не идёт).
    game.results.push({
      title: track.title,
      artist: track.artist,
      ms: game.elapsedMs - game.songStartMs,
    });
    gameStatus.textContent = `Верно: ${track.title} — ${track.artist}`;
    setTimeout(() => void nextClip(), 900);
  } else {
    gameStatus.textContent = "Не то, слушаем дальше";
    gameGuess.classList.add("hidden");
    game.awaitingGuess = false;
    void gameAudio.play();
  }
}

function dontKnow(): void {
  if (!game) return;
  const track = game.tracks[game.index];
  game.missed += 1;
  game.results.push({ title: track.title, artist: track.artist, ms: null });
  gameStatus.textContent = `Пропущено: ${track.title} — ${track.artist}`;
  setTimeout(() => void nextClip(), 900);
}

async function finishGame(): Promise<void> {
  if (!game) return;
  stopTimer();
  const { guessed, missed, elapsedMs, roomId, results } = game;
  try {
    await roomApi.saveResult(roomId, {
      guessed,
      missed,
      durationMs: elapsedMs,
      details: results,
    });
  } catch {
    /* результат не сохранился — не страшно */
  }
  game = null;
  showResults(roomId, guessed, missed, elapsedMs, results);
}

/** Экран результатов: стат-карточки + разбор по песням с временем. */
function showResults(
  roomId: number,
  guessed: number,
  missed: number,
  elapsedMs: number,
  results: SongResult[],
): void {
  gamePlayArea.classList.add("hidden");
  gameCounter.textContent = "";
  gameProgress.innerHTML = "";
  gameResults.innerHTML = `
    <div class="gr-stats">
      <div class="gr-stat"><span class="gr-stat-label">Угадано</span><span class="gr-stat-value ok">${guessed}</span></div>
      <div class="gr-stat"><span class="gr-stat-label">Мимо</span><span class="gr-stat-value miss">${missed}</span></div>
      <div class="gr-stat"><span class="gr-stat-label">Время</span><span class="gr-stat-value">${formatGameTime(elapsedMs)}</span></div>
    </div>`;
  const table = document.createElement("div");
  gameResults.appendChild(table);
  renderSongResults(table, results);
  const back = document.createElement("button");
  back.className = "auth-btn room-card-play";
  back.textContent = "К комнате";
  back.addEventListener("click", () => navBus.emit("open-room", { id: roomId }));
  gameResults.appendChild(back);
  gameResults.classList.remove("hidden");
}

export function initGamePage(): void {
  // Таймер идёт только пока играет клип.
  gameAudio.addEventListener("play", () => {
    startTimer();
    gameWave.classList.add("playing");
    gamePlaypause.innerHTML = ICON_PAUSE;
  });
  gameAudio.addEventListener("pause", () => {
    stopTimer();
    gameWave.classList.remove("playing");
    gamePlaypause.innerHTML = ICON_PLAY;
  });
  gameAudio.addEventListener("ended", stopTimer);

  // Кнопка в waveform: играет → стоп и угадываем; ждём ответа → слушаем дальше.
  gamePlaypause.addEventListener("click", () => {
    if (!game) return;
    if (!game.awaitingGuess) {
      beginGuess();
    } else {
      gameGuess.classList.add("hidden");
      game.awaitingGuess = false;
      void gameAudio.play();
    }
  });

  // Пробел — остановить музыку и открыть поле ответа.
  document.addEventListener("keydown", (e) => {
    if (
      e.code === "Space" &&
      game &&
      !game.awaitingGuess &&
      isViewVisible("game-view")
    ) {
      e.preventDefault();
      beginGuess();
    }
  });

  initGameSuggest(gameInput, gameSuggest, (item) =>
    tryGuess(item.title, item.artist),
  );
  gameInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") tryGuess(gameInput.value, "");
  });
  gameDontKnowBtn.addEventListener("click", dontKnow);

  navBus.on("game:start", startGame);
  navBus.on("game:stop", stopGame);
}
