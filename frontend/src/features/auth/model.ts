import { getCurrentUser, setCurrentUser } from "../../entities/session/model";
import { userApi } from "../../entities/user/api";
import { resetLikedIds } from "../like-track/model";
import { resetDownloadedIds } from "../download-track/model";
import { navBus } from "../../shared/lib/nav";
import type { User } from "../../shared/api/types";

/**
 * Модель фичи аутентификации: операции над сессией.
 * UI-модалка — features/auth/ui/auth-modal.
 */

export async function login(email: string, password: string): Promise<User> {
  const { user } = await userApi.login(email, password);
  setCurrentUser(user);
  navBus.emit("auth:changed", undefined);
  return user;
}

export async function register(
  email: string,
  password: string,
  name: string,
): Promise<User> {
  const { user } = await userApi.register(email, password, name);
  setCurrentUser(user);
  navBus.emit("auth:changed", undefined);
  return user;
}

export async function logout(): Promise<void> {
  await userApi.logout().catch(() => {});
  setCurrentUser(null);
  resetLikedIds();
  resetDownloadedIds();
  navBus.emit("auth:changed", undefined);
  navBus.emit("recs:reload", undefined);
  navBus.emit("nav:main", undefined);
}

/** Восстановление сессии при загрузке страницы. */
export async function refreshMe(): Promise<User | null> {
  try {
    const { user } = await userApi.me();
    setCurrentUser(user);
  } catch {
    setCurrentUser(null);
  }
  navBus.emit("auth:changed", undefined);
  return getCurrentUser();
}

/** true, если пользователь авторизован; иначе просит открыть модалку. */
export function requireAuth(): boolean {
  if (getCurrentUser()) return true;
  navBus.emit("auth:required", undefined);
  return false;
}
