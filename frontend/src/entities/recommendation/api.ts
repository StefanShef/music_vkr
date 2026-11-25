import { apiGet, apiPost } from "../../shared/api/client";
import type { Track } from "../../shared/api/types";

/** API рекомендаций на главной. */
export const recommendationApi = {
  get: () => apiGet<Track[]>("/api/recommendations"),
  shake: () => apiPost<Track[]>("/api/recommendations/shake"),
};
