/**
 * Аутентификация: регистрация/вход по email+пароль,
 * сессия в httpOnly-куке (токен хранится в таблице sessions).
 * Пароли — bcrypt (пакет bcryptjs, чистый JS: собирается и в alpine).
 */

import { randomBytes } from "node:crypto";

import bcrypt from "bcryptjs";

import * as db from "./db.mjs";

export const SESSION_COOKIE = "session";
const SESSION_TTL_DAYS = 30;

export function isAuthEnabled() {
  return db.isDbEnabled();
}

export async function hashPassword(password) {
  return bcrypt.hash(password, 10);
}

export async function verifyPassword(password, hash) {
  return bcrypt.compare(password, hash);
}

/** Создаёт сессию и возвращает { token, maxAgeMs }. */
export async function startSession(userId) {
  const token = randomBytes(32).toString("hex");
  const maxAgeMs = SESSION_TTL_DAYS * 24 * 60 * 60 * 1000;
  await db.createSession(token, userId, new Date(Date.now() + maxAgeMs));
  return { token, maxAgeMs };
}

/** Пользователь из куки запроса (или null). */
export async function getRequestUser(req) {
  const token = req.cookies?.[SESSION_COOKIE];
  if (!token) return null;
  return db.getSessionUser(token);
}

export async function endSession(req) {
  const token = req.cookies?.[SESSION_COOKIE];
  if (token) await db.deleteSession(token);
}

/** Middleware: 401, если пользователь не авторизован. */
export async function requireUser(req, res, next) {
  if (!isAuthEnabled()) {
    return res.status(503).json({ error: "Аккаунты недоступны: не настроена база данных" });
  }
  const user = await getRequestUser(req);
  if (!user) {
    return res.status(401).json({ error: "Требуется вход в аккаунт" });
  }
  req.user = user;
  next();
}
