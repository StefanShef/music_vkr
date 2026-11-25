import type { User } from "../../shared/api/types";

/**
 * Сессия: авторизованный пользователь.
 * Хранилище уровня entity — читать могут все, меняет только features/auth.
 */
let currentUser: User | null = null;

export function getCurrentUser(): User | null {
  return currentUser;
}

export function setCurrentUser(user: User | null): void {
  currentUser = user;
}
