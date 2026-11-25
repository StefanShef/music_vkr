import { waveApi } from "../../entities/wave/api";
import type { WaveEventAction } from "../../entities/wave/api";
import { trackApi } from "../../entities/track/api";
import type { Track } from "../../shared/api/types";
import { Bus } from "../../shared/lib/bus";

/**
 * Сеанс «Моей волны»: флаг активности, история треков сеанса
 * (для кнопки «Назад»), префетч следующего шага и отправка оценок.
 *
 * Сессия живёт независимо от страницы волны: при сворачивании страницы
 * трек продолжает играть, автопродолжение по концу трека работает,
 * а кнопки оценок доступны в панели плеера. Сессия завершается, когда
 * пользователь вручную выбирает другой трек (selectTrack без wave).
 *
 * События waveEvents:
 * - "track" — новый трек волны (плеер играет, страница рендерит);
 * - "status" — сообщение для страницы (null — скрыть);
 * - "active" — сессия началась/завершилась (плеер переключает кнопки).
 */

export type WaveSessionAction =
  | "session_like"
  | "session_neutral"
  | "session_dislike";

type OutcomeKey = "like" | "neutral" | "dislike";

const ACTION_TO_KEY: Record<WaveSessionAction, OutcomeKey> = {
  session_like: "like",
  session_neutral: "neutral",
  session_dislike: "dislike",
};
const OUTCOME_KEYS: OutcomeKey[] = ["like", "neutral", "dislike"];

interface PrefetchedCandidate {
  track: Track;
  /** blob-URL, когда трек докачан; null — ещё качается или не удалось. */
  objectUrl: string | null;
  ready: Promise<void>;
}

export const waveEvents = new Bus<{
  track: { track: Track; srcOverride?: string };
  status: string | null;
  active: boolean;
}>();

let waveActive = false;
let history: Track[] = [];
let index = -1;

/** Счётчик поколений: отменяет устаревшие префетчи при переходе. */
let prefetchGen = 0;
const prefetched: Record<OutcomeKey, PrefetchedCandidate | null> = {
  like: null,
  neutral: null,
  dislike: null,
};

function revokeCandidate(cand: PrefetchedCandidate | null): void {
  if (!cand) return;
  if (cand.objectUrl) URL.revokeObjectURL(cand.objectUrl);
  else {
    // Blob ещё качается — отзовём, когда докачается (он уже не нужен).
    void cand.ready.then(() => {
      if (cand.objectUrl) URL.revokeObjectURL(cand.objectUrl);
    });
  }
}

function clearPrefetched(except?: OutcomeKey, preserveUrl?: string | null): void {
  for (const key of OUTCOME_KEYS) {
    if (key === except) continue;
    const cand = prefetched[key];
    // Один и тот же трек мог выпасть на несколько исходов: общий blob-URL
    // выбранного исхода отзывать нельзя.
    if (cand?.objectUrl && cand.objectUrl === preserveUrl) {
      prefetched[key] = null;
      continue;
    }
    revokeCandidate(cand);
    prefetched[key] = null;
  }
}

export function isWaveActive(): boolean {
  return waveActive;
}

export function setWaveActive(value: boolean): void {
  if (waveActive === value) return;
  waveActive = value;
  if (!value) {
    // Завершение сессии: префетч больше не нужен.
    prefetchGen += 1;
    clearPrefetched();
  }
  waveEvents.emit("active", value);
}

/** Новый сеанс: сброс истории и серверных оценок. */
export function startWaveSession(): void {
  history = [];
  index = -1;
  prefetchGen += 1;
  clearPrefetched();
  waveActive = true;
  waveEvents.emit("active", true);
  waveApi.resetSession().catch(() => {});
}

export function currentIndex(): number {
  return index;
}

export function pushTrack(track: Track): void {
  // Если ходили «Назад», хвост истории обрезаем — дальше новая ветка.
  history = history.slice(0, index + 1);
  history.push(track);
  index = history.length - 1;
}

export function canGoPrev(): boolean {
  return index > 0;
}

export function currentTrack(): Track | null {
  return index >= 0 ? history[index] : null;
}

/** Оценка уходящего трека; молча игнорирует отсутствие canonicalId. */
export function sendWaveEvent(canonicalId: string | undefined, action: WaveEventAction): void {
  if (!canonicalId) return;
  waveApi.event(canonicalId, action).catch(() => {});
}

/**
 * Префетч следующего шага: сервер возвращает по треку на каждый исход,
 * клиент качает их blob'ами. Один и тот же трек может выпасть на несколько
 * исходов — blob качается один раз и разделяется.
 */
async function prefetchOutcomes(track: Track): Promise<void> {
  if (!track.canonicalId) return;
  const gen = ++prefetchGen;
  clearPrefetched();
  try {
    const result = await waveApi.prefetch(track.canonicalId);
    if (gen !== prefetchGen) return; // пока ждали, пользователь ушёл дальше
    const blobById = new Map<string, Promise<string | null>>();
    const loadBlob = (t: Track): Promise<string | null> => {
      const id = t.canonicalId ?? `${t.artist} ${t.title}`;
      let promise = blobById.get(id);
      if (!promise) {
        promise = (async () => {
          try {
            const resp = await fetch(trackApi.streamUrl(t));
            if (!resp.ok) return null;
            const blob = await resp.blob();
            return URL.createObjectURL(blob);
          } catch {
            return null;
          }
        })();
        blobById.set(id, promise);
      }
      return promise;
    };
    for (const key of OUTCOME_KEYS) {
      const t = result[key];
      if (!t) continue;
      const cand: PrefetchedCandidate = {
        track: t,
        objectUrl: null,
        ready: Promise.resolve(),
      };
      cand.ready = loadBlob(t).then((url) => {
        if (gen !== prefetchGen) {
          // Поколение сменилось: blob не присвоен кандидату — отзовём сами.
          if (url && !cand.objectUrl) URL.revokeObjectURL(url);
          return;
        }
        cand.objectUrl = url;
      });
      prefetched[key] = cand;
    }
  } catch {
    // Префетч опционален: при ошибке работает живой запрос /api/wave/next.
  }
}

function emitTrack(track: Track, srcOverride?: string): void {
  waveEvents.emit("track", { track, srcOverride });
  waveEvents.emit("status", null);
}

/** Живой запрос следующего трека (старт волны и фолбэк без префетча). */
async function loadNext(): Promise<void> {
  waveEvents.emit("status", "Подбираю трек…");
  try {
    const data = await waveApi.next();
    pushTrack(data);
    emitTrack(data);
    void prefetchOutcomes(data);
  } catch (err) {
    waveEvents.emit(
      "status",
      err instanceof Error ? err.message : String(err),
    );
  }
}

/** Переход «Далее»: используем просчитанный заранее исход, если он есть. */
export async function waveAdvance(action: WaveSessionAction): Promise<void> {
  const prev = currentTrack();
  if (prev) sendWaveEvent(prev.canonicalId, action);
  const key = ACTION_TO_KEY[action];
  const cand = prefetched[key];
  prefetchGen += 1; // текущий цикл префетча завершён
  const src = cand?.objectUrl ?? undefined;
  clearPrefetched(key, src);
  prefetched[key] = null;

  if (!cand) {
    await loadNext(); // фолбэк: исход не был просчитан
    return;
  }
  const track = cand.track;
  if (!cand.objectUrl) {
    // Blob не успел докачаться: играем прогретый поток, blob отзовём.
    revokeCandidate(cand);
  }
  pushTrack(track);
  emitTrack(track, src);
  void prefetchOutcomes(track);
}

/** «Назад» по истории сеанса. */
export function wavePrev(): void {
  if (index <= 0) return;
  index -= 1;
  const track = history[index];
  prefetchGen += 1;
  clearPrefetched();
  emitTrack(track);
  void prefetchOutcomes(track);
}

/**
 * Открытие страницы волны: если сессия уже идёт (сворачивали страницу) —
 * просто показываем текущий трек; иначе начинаем новый сеанс.
 */
export async function ensureWaveSession(): Promise<void> {
  if (waveActive && currentTrack()) {
    emitTrack(currentTrack() as Track);
    return;
  }
  startWaveSession();
  await loadNext();
}
