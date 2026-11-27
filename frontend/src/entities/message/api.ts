import { apiGet, apiPost } from "../../shared/api/client";
import type { ChatMessage, MessagesOverview } from "../../shared/api/types";

/** REST мессенджера: история и список бесед (realtime — features/messenger). */
export const messageApi = {
  overview: () => apiGet<MessagesOverview>("/api/messages"),
  history: (friendId: number) =>
    apiGet<ChatMessage[]>(`/api/messages/${friendId}`),
  markRead: (friendId: number) =>
    apiPost<{ ok: boolean }>(`/api/messages/${friendId}/read`),
};
