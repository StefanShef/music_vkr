import { isViewVisible, showView } from "../../app/router";
import { roomApi } from "../../entities/room/api";
import { initGameSuggest } from "../../features/game-guess/model";
import type { RoomDetails } from "../../shared/api/types";
import { formatGameTime } from "../../shared/lib/format";
import { normGuess } from "../../shared/lib/norm";
import { navBus } from "../../shared/lib/nav";
import { pauseMainAudio } from "../../widgets/player";

/**
 * Игра «Угадай мелодию»: 20-секундные отрывки, таймер идёт,
 * пока играет клип; пробел — остановить и угадать.
 */

const gameCounter = document.getElementById("game-counter") as HTMLElement;
const gameTimer = document.getElementById("game-timer") as HTMLElement;
const gameStatus = document.getElementById("game-status") as HTMLElement;
const gameGuess = document.getElementById("game-guess") as HTMLElement;
const gameInput = document.getElementById("game-input") as HTMLInputElement;
const gameSuggest = document.getElementById("game-suggest") as HTMLElement;
const gameDontKnowBtn = document.getElementById(
  "game-dontknow",
) as HTMLButtonElement;
const gameAudio = document.getElementById("game-audio") as HTMLAudioElement;

interface GameState {
  roomId: number;
  tracks: { title: string; artist: string }[];
  index: number;
  guessed: number;
  missed: number;
  elapsedMs: number;
  timerId: ReturnType<typeof setInterval> | null;
  awaitingGuess: boolean;
}

let game: GameState | null = null;

function startGame(room: RoomDetails): void {
  pauseMainAudio(); // основной плеер тишит, чтобы не мешать
  game = {
    roomId: room.id,
    tracks: [...room.tracks].sort(() => Math.random() - 0.5),
    index: -1,
    guessed: 0,
    missed: 0,
    elapsedMs: 0,
    timerId: null,
    awaitingGuess: false,
  };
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
  if (game.index >= game.tracks.length) {
    await finishGame();
    return;
  }
  const track = game.tracks[game.index];
  game.awaitingGuess = false;
  gameGuess.classList.add("hidden");
  gameInput.value = "";
  gameCounter.textContent = `Трек ${game.index + 1} / ${game.tracks.length}`;
  gameStatus.textContent = "Загружаю отрывок…";
  try {
    const { clipUrl } = await roomApi.clip(game.roomId, track);
    gameStatus.textContent = "Слушайте! Пробел — угадать.";
    gameAudio.src = clipUrl;
    await gameAudio.play();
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
  gameStatus.textContent = `Пропущено: ${track.title} — ${track.artist}`;
  setTimeout(() => void nextClip(), 900);
}

async function finishGame(): Promise<void> {
  if (!game) return;
  stopTimer();
  const { guessed, missed, elapsedMs, roomId } = game;
  try {
    await roomApi.saveResult(roomId, { guessed, missed, durationMs: elapsedMs });
  } catch {
    /* результат не сохранился — не страшно */
  }
  gameStatus.textContent = `Готово! Угадано ${guessed} из ${guessed + missed} за ${formatGameTime(elapsedMs)}`;
  game = null;
  setTimeout(() => navBus.emit("open-room", { id: roomId }), 1200);
}

export function initGamePage(): void {
  // Таймер идёт только пока играет клип.
  gameAudio.addEventListener("play", startTimer);
  gameAudio.addEventListener("pause", stopTimer);
  gameAudio.addEventListener("ended", stopTimer);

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
