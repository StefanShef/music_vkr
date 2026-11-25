import { apiGet, apiPost } from "../../shared/api/client";
import type { Track } from "../../shared/api/types";

export type WaveEventAction =
  | "play"
  | "like"
  | "skip"
  | "session_like"
  | "session_neutral"
  | "session_dislike";

/** Просчитанные заранее исходы кнопки «Дальше» для текущего трека. */
export interface WavePrefetchResult {
  like: Track | null;
  neutral: Track | null;
  dislike: Track | null;
}

/** API «Моей волны». */
export const waveApi = {
  next: () => apiGet<Track>("/api/wave/next"),
  resetSession: () => apiPost<{ ok: boolean }>("/api/wave/session"),
  event: (canonicalId: string, action: WaveEventAction) =>
    apiPost<{ ok: boolean }>("/api/wave/event", { canonicalId, action }),
  prefetch: (canonicalId: string) =>
    apiPost<WavePrefetchResult>("/api/wave/prefetch", { canonicalId }),
};
