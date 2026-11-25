import {
  apiDelete,
  apiGet,
  apiPost,
} from "../../shared/api/client";
import type {
  FriendEntry,
  FriendRequestResult,
  LikedRow,
  ProfileData,
  User,
} from "../../shared/api/types";

/** API аккаунта, лайков, профиля и друзей. */
export const userApi = {
  // --- auth ---
  me: () => apiGet<{ user: User | null }>("/api/auth/me"),
  login: (email: string, password: string) =>
    apiPost<{ user: User }>("/api/auth/login", { email, password }),
  register: (email: string, password: string, name: string) =>
    apiPost<{ user: User }>("/api/auth/register", { email, password, name }),
  logout: () => apiPost<{ ok: boolean }>("/api/auth/logout"),

  // --- лайки ---
  getLikes: () => apiGet<LikedRow[]>("/api/likes"),

  // --- друзья ---
  getFriends: () => apiGet<FriendEntry[]>("/api/friends"),

  // --- профиль и друзья ---
  getProfile: () => apiGet<ProfileData>("/api/profile"),
  getFriend: (id: number) => apiGet<ProfileData>(`/api/friends/${id}`),
  sendFriendRequest: (code: string) =>
    apiPost<FriendRequestResult>("/api/friends", { code }),
  acceptRequest: (id: number) =>
    apiPost<{ ok: boolean }>(`/api/friend-requests/${id}/accept`),
  rejectRequest: (id: number) =>
    apiPost<{ ok: boolean }>(`/api/friend-requests/${id}/reject`),
  removeFriend: (id: number) =>
    apiDelete<{ ok: boolean }>(`/api/friends/${id}`),
};
