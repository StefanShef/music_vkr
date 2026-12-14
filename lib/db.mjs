/**
 * db.mjs
 * Слой работы с PostgreSQL.
 *
 * БД включается переменной окружения DATABASE_URL. Без неё приложение
 * работает в режиме «только API» (удобно для локальной разработки).
 *
 * Храним карточки треков из внешних API: при успешной выборке
 * данные upsert'ятся, при недоступности API — читаются из БД.
 */

import { readFile } from "node:fs/promises";
import { randomBytes } from "node:crypto";

import pg from "pg";

import { searchTracksDeezer } from "./deezer.mjs";

const { Pool } = pg;

let pool = null;

export function isDbEnabled() {
  return Boolean(process.env.DATABASE_URL);
}

// Экспортирован для lib/canon.mjs (канонический слой recsys).
export function getPool() {
  if (!pool) {
    pool = new Pool({ connectionString: process.env.DATABASE_URL });
  }
  return pool;
}

/** Уникальный код дружбы: 8 hex-символов (4 случайных 16-битных значения). */
function generateFriendCode() {
  return randomBytes(4).toString("hex");
}

export async function initSchema() {
  const sql = await readFile(new URL("../db/schema.sql", import.meta.url), "utf8");
  await getPool().query(sql);
  await backfillFriendCodes();
}

/** Проставляет friend_code пользователям, у которых его ещё нет. */
async function backfillFriendCodes() {
  const { rows } = await getPool().query(`SELECT id FROM users WHERE friend_code IS NULL`);
  for (const { id } of rows) {
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        await getPool().query(`UPDATE users SET friend_code = $1 WHERE id = $2`, [
          generateFriendCode(),
          id,
        ]);
        break;
      } catch (err) {
        if (err.code !== "23505") throw err; // коллизия кода — пробуем ещё раз
      }
    }
  }
}

async function upsertArtist(client, { name, photoUrl }) {
  const { rows } = await client.query(
    `INSERT INTO artists (name, photo_url)
     VALUES ($1, $2)
     ON CONFLICT (name) DO UPDATE
       SET photo_url = COALESCE(EXCLUDED.photo_url, artists.photo_url)
     RETURNING id`,
    [name, photoUrl],
  );
  return rows[0].id;
}

async function upsertAlbum(client, { title, artistId, releaseMbid, coverUrl, coverSource, date }) {
  const { rows } = await client.query(
    `INSERT INTO albums (title, artist_id, release_mbid, cover_url, cover_source, release_date)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (title, artist_id) DO UPDATE
       SET release_mbid = COALESCE(EXCLUDED.release_mbid, albums.release_mbid),
           cover_url    = COALESCE(EXCLUDED.cover_url, albums.cover_url),
           cover_source = COALESCE(EXCLUDED.cover_source, albums.cover_source),
           release_date = COALESCE(EXCLUDED.release_date, albums.release_date)
     RETURNING id`,
    [title, artistId, releaseMbid, coverUrl, coverSource, date],
  );
  return rows[0].id;
}

async function upsertTrack(client, track, { artistId, albumId }) {
  const values = [
    track.mbid,
    track.title,
    artistId,
    albumId,
    track.durationMs ?? null,
    track.source,
    track.rank ?? null,
    track.score ?? null,
  ];
  // Два пути upsert'а: по MBID (MusicBrainz) либо по естественному ключу
  // (title, artist, source) — для записей чарта Deezer без MBID.
  const conflict = track.mbid ? "(mbid)" : "(title, artist_id, source)";
  await client.query(
    `INSERT INTO tracks (mbid, title, artist_id, album_id, duration_ms, source, rank, score)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     ON CONFLICT ${conflict} DO UPDATE
       SET album_id    = COALESCE(EXCLUDED.album_id, tracks.album_id),
           duration_ms = COALESCE(EXCLUDED.duration_ms, tracks.duration_ms),
           rank        = COALESCE(EXCLUDED.rank, tracks.rank),
           score       = COALESCE(EXCLUDED.score, tracks.score),
           updated_at  = now()`,
    values,
  );
}

/**
 * Сохраняет карточки треков (формат /api/tracks и /api/chart) в БД
 * одной транзакцией.
 */
export async function saveTracks(tracks, source) {
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    for (const track of tracks) {
      const artistId = await upsertArtist(client, { name: track.artist, photoUrl: track.artistPhoto });
      const albumId = track.album
        ? await upsertAlbum(client, {
            title: track.album,
            artistId,
            releaseMbid: track.releaseMbid,
            coverUrl: track.coverUrl,
            coverSource: track.coverSource,
            date: track.date,
          })
        : null;
      await upsertTrack(client, { ...track, source }, { artistId, albumId });
    }
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

/** Читает карточки треков заданного источника ('musicbrainz' | 'deezer-chart'). */
export async function getTracksBySource(source) {
  const { rows } = await getPool().query(
    `SELECT t.mbid,
            t.title,
            t.duration_ms   AS "durationMs",
            t.rank,
            t.score,
            t.audio_path    AS "audioPath",
            a.name          AS artist,
            a.photo_url     AS "artistPhoto",
            al.title        AS album,
            al.release_mbid AS "releaseMbid",
            al.cover_url    AS "coverUrl",
            al.cover_source AS "coverSource",
            al.release_date AS date
     FROM tracks t
     JOIN artists a ON a.id = t.artist_id
     LEFT JOIN albums al ON al.id = t.album_id
     WHERE t.source = $1
     ORDER BY t.rank ASC NULLS LAST, t.score DESC NULLS LAST, t.id`,
    [source],
  );
  return rows;
}

/** Отмечает трек как скачанный (по названию и исполнителю). */
export async function setAudioPath(title, artist, audioPath) {
  await getPool().query(
    `UPDATE tracks SET audio_path = $3, updated_at = now()
     FROM artists a
     WHERE tracks.artist_id = a.id
       AND tracks.title = $1 AND a.name = $2`,
    [title, artist, audioPath],
  );
}

/** Путь к локальному MP3 трека (если скачан), иначе null. */
export async function getAudioPath(title, artist) {
  const { rows } = await getPool().query(
    `SELECT t.audio_path AS "audioPath"
     FROM tracks t JOIN artists a ON a.id = t.artist_id
     WHERE t.title = $1 AND a.name = $2 AND t.audio_path IS NOT NULL
     LIMIT 1`,
    [title, artist],
  );
  return rows[0]?.audioPath ?? null;
}

/** Осталась ли та же композиция в чужих «Скачанное» (кроме exceptUserId). */
export async function isDownloadedElsewhere(trackId, exceptUserId) {
  const { rows } = await getPool().query(
    `SELECT 1 FROM playlist_tracks pt
     JOIN playlists p ON p.id = pt.playlist_id
     WHERE pt.track_id = $1 AND p.name = 'Скачанное' AND p.user_id <> $2
     LIMIT 1`,
    [trackId, exceptUserId],
  );
  return rows.length > 0;
}

// --- Пользователи и сессии ---

export async function createUser({ email, passwordHash, displayName }) {
  // friend_code может столкнуться с чужим — перегенерируем до 5 раз.
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const { rows } = await getPool().query(
        `INSERT INTO users (email, password_hash, display_name, friend_code)
         VALUES ($1, $2, $3, $4) RETURNING id, email, display_name AS name, friend_code AS "friendCode"`,
        [email.toLowerCase(), passwordHash, displayName, generateFriendCode()],
      );
      return rows[0];
    } catch (err) {
      if (err.constraint !== "users_friend_code_key") throw err;
    }
  }
  throw new Error("Не удалось сгенерировать уникальный код пользователя");
}

export async function findUserByEmail(email) {
  const { rows } = await getPool().query(
    `SELECT id, email, display_name AS name, password_hash FROM users WHERE email = $1`,
    [email.toLowerCase()],
  );
  return rows[0] ?? null;
}

export async function createSession(token, userId, expiresAt) {
  await getPool().query(
    `INSERT INTO sessions (token, user_id, expires_at) VALUES ($1, $2, $3)`,
    [token, userId, expiresAt],
  );
}

/** Возвращает пользователя по токену сессии или null (просроченные чистит). */
export async function getSessionUser(token) {
  const { rows } = await getPool().query(
    `DELETE FROM sessions WHERE expires_at < now() RETURNING token`,
  );
  void rows; // периодическая самоочистка просроченных сессий
  const res = await getPool().query(
    `SELECT u.id, u.email, u.display_name AS name
     FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token = $1 AND s.expires_at > now()`,
    [token],
  );
  return res.rows[0] ?? null;
}

export async function deleteSession(token) {
  await getPool().query(`DELETE FROM sessions WHERE token = $1`, [token]);
}

// --- Лайки ---

export async function getLikes(userId) {
  const { rows } = await getPool().query(
    `SELECT track_id AS "trackId", track FROM likes WHERE user_id = $1
     ORDER BY created_at DESC`,
    [userId],
  );
  return rows;
}

export async function addLike(userId, trackId, track) {
  await getPool().query(
    `INSERT INTO likes (user_id, track_id, track) VALUES ($1, $2, $3)
     ON CONFLICT (user_id, track_id) DO NOTHING`,
    [userId, trackId, JSON.stringify(track)],
  );
}

export async function removeLike(userId, trackId) {
  await getPool().query(`DELETE FROM likes WHERE user_id = $1 AND track_id = $2`, [userId, trackId]);
}

// --- Плейлисты ---

/**
 * Права пользователя на плейлист: null — нет доступа вовсе;
 * владелец всегда имеет оба права, участник — согласно playlist_members.
 */
export async function getPlaylistAccess(userId, playlistId) {
  const { rows } = await getPool().query(
    `SELECT p.user_id AS owner, m.user_id AS member,
            m.can_add AS "canAdd", m.can_remove AS "canRemove"
     FROM playlists p
     LEFT JOIN playlist_members m ON m.playlist_id = p.id AND m.user_id = $2
     WHERE p.id = $1`,
    [playlistId, userId],
  );
  if (rows.length === 0) return null;
  const r = rows[0];
  if (r.owner === userId) return { role: "owner", canAdd: true, canRemove: true };
  if (r.member == null) return null;
  return { role: "member", canAdd: r.canAdd, canRemove: r.canRemove };
}

/** Свои плейлисты + совместные, где пользователь — участник. */
export async function getPlaylists(userId) {
  const { rows } = await getPool().query(
    `SELECT p.id, p.name, p.is_public AS "isPublic",
            COUNT(pt.track_id)::int AS "trackCount",
            (p.user_id = $1) AS "isOwner",
            u.display_name AS "ownerName",
            COALESCE(m.can_add, true) AS "canAdd",
            COALESCE(m.can_remove, true) AS "canRemove"
     FROM playlists p
     JOIN users u ON u.id = p.user_id
     LEFT JOIN playlist_members m ON m.playlist_id = p.id AND m.user_id = $1
     LEFT JOIN playlist_tracks pt ON pt.playlist_id = p.id
     WHERE p.user_id = $1 OR m.user_id = $1
     GROUP BY p.id, u.display_name, m.can_add, m.can_remove
     ORDER BY p.created_at DESC`,
    [userId],
  );
  return rows;
}

export async function createPlaylist(userId, name) {
  const { rows } = await getPool().query(
    `INSERT INTO playlists (user_id, name) VALUES ($1, $2) RETURNING id, name`,
    [userId, name],
  );
  return rows[0];
}

/** Удаляет плейлист, только если он принадлежит пользователю. */
export async function deletePlaylist(userId, playlistId) {
  const { rowCount } = await getPool().query(
    `DELETE FROM playlists WHERE id = $1 AND user_id = $2`,
    [playlistId, userId],
  );
  return rowCount > 0;
}

/**
 * Треклист плейлиста с правами доступа: владелец и участник видят всегда;
 * не участник — только если плейлист открытый и владелец у него в друзьях
 * (тогда role = "viewer", всё readonly).
 */
export async function getPlaylistTracks(userId, playlistId) {
  const access = await getPlaylistAccess(userId, playlistId);
  if (!access) return getSharedPlaylistTracks(userId, playlistId);
  const { rows: meta } = await getPool().query(
    `SELECT p.id, p.name, p.is_public AS "isPublic", u.display_name AS "ownerName"
     FROM playlists p JOIN users u ON u.id = p.user_id WHERE p.id = $1`,
    [playlistId],
  );
  const { rows } = await getPool().query(
    `SELECT track_id AS "trackId", track FROM playlist_tracks
     WHERE playlist_id = $1 ORDER BY added_at DESC`,
    [playlistId],
  );
  return {
    id: meta[0].id,
    name: meta[0].name,
    isPublic: meta[0].isPublic,
    ownerName: meta[0].ownerName,
    role: access.role,
    canAdd: access.canAdd,
    canRemove: access.canRemove,
    tracks: rows,
  };
}

/** Добавить трек: владелец или участник с can_add; false — нет прав. */
export async function addPlaylistTrack(userId, playlistId, trackId, track) {
  const access = await getPlaylistAccess(userId, playlistId);
  if (!access?.canAdd) return false;
  await getPool().query(
    `INSERT INTO playlist_tracks (playlist_id, track_id, track) VALUES ($1, $2, $3)
     ON CONFLICT (playlist_id, track_id) DO NOTHING`,
    [playlistId, trackId, JSON.stringify(track)],
  );
  return true;
}

/**
 * Удалить трек: владелец или участник с can_remove.
 * Возвращает "ok" | "forbidden" | "not_found".
 */
export async function removePlaylistTrack(userId, playlistId, trackId) {
  const access = await getPlaylistAccess(userId, playlistId);
  if (!access?.canRemove) return "forbidden";
  const { rowCount } = await getPool().query(
    `DELETE FROM playlist_tracks
     WHERE playlist_id = $1 AND track_id = $2`,
    [playlistId, trackId],
  );
  return rowCount > 0 ? "ok" : "not_found";
}

// --- Совместные плейлисты: управление участниками (только владелец) ---

/** Участники плейлиста с правами; null, если плейлист не принадлежит userId. */
export async function getPlaylistMembers(ownerId, playlistId) {
  const own = await getPool().query(
    `SELECT id FROM playlists WHERE id = $1 AND user_id = $2`,
    [playlistId, ownerId],
  );
  if (own.rows.length === 0) return null;
  const { rows } = await getPool().query(
    `SELECT m.user_id AS "userId", u.display_name AS name,
            u.friend_code AS "friendCode",
            m.can_add AS "canAdd", m.can_remove AS "canRemove"
     FROM playlist_members m JOIN users u ON u.id = m.user_id
     WHERE m.playlist_id = $1 ORDER BY m.added_at`,
    [playlistId],
  );
  return rows;
}

/**
 * Добавляет участника (или обновляет его права). Участником может стать
 * только друг владельца; false — плейлист чужой или пользователь не друг.
 */
export async function addPlaylistMember(ownerId, playlistId, friendId, { canAdd, canRemove }) {
  const { rows } = await getPool().query(
    `SELECT p.id FROM playlists p
     JOIN friendships f ON f.user_id = $1 AND f.friend_id = $3
     WHERE p.id = $2 AND p.user_id = $1`,
    [ownerId, playlistId, friendId],
  );
  if (rows.length === 0) return false;
  await getPool().query(
    `INSERT INTO playlist_members (playlist_id, user_id, can_add, can_remove)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (playlist_id, user_id)
     DO UPDATE SET can_add = $3, can_remove = $4`,
    [playlistId, friendId, canAdd, canRemove],
  );
  return true;
}

/** Обновляет права участника; false — нет такого участника или плейлист чужой. */
export async function updatePlaylistMember(ownerId, playlistId, memberId, { canAdd, canRemove }) {
  const { rowCount } = await getPool().query(
    `UPDATE playlist_members m SET can_add = $4, can_remove = $5
     FROM playlists p
     WHERE m.playlist_id = p.id AND p.user_id = $1
       AND m.playlist_id = $2 AND m.user_id = $3`,
    [ownerId, playlistId, memberId, canAdd, canRemove],
  );
  return rowCount > 0;
}

/** Удаляет участника; false — нет такого участника или плейлист чужой. */
export async function removePlaylistMember(ownerId, playlistId, memberId) {
  const { rowCount } = await getPool().query(
    `DELETE FROM playlist_members m USING playlists p
     WHERE m.playlist_id = p.id AND p.user_id = $1
       AND m.playlist_id = $2 AND m.user_id = $3`,
    [ownerId, playlistId, memberId],
  );
  return rowCount > 0;
}

// --- Социальный модуль: прослушивание, статистика, друзья ---

export async function recordListen(userId, trackId, track, seconds) {
  await getPool().query(
    `INSERT INTO listening_events (user_id, track_id, track, seconds) VALUES ($1, $2, $3, $4)`,
    [userId, trackId, JSON.stringify(track), seconds],
  );
}

/** Мини-статистика профиля: минуты, любимые исполнители, счётчики. */
export async function getProfileStats(userId) {
  const p = getPool();
  const [minutes, topArtists, likes, playlists, friends] = await Promise.all([
    p.query(
      `SELECT
         COALESCE(SUM(seconds) FILTER (WHERE listened_at > now() - interval '7 days'), 0)::int AS week_sec,
         COALESCE(SUM(seconds), 0)::int AS total_sec
       FROM listening_events WHERE user_id = $1`,
      [userId],
    ),
    p.query(
      `SELECT track->>'artist' AS artist, SUM(seconds)::int AS seconds
       FROM listening_events WHERE user_id = $1
       GROUP BY 1 ORDER BY seconds DESC LIMIT 5`,
      [userId],
    ),
    p.query(`SELECT COUNT(*)::int AS c FROM likes WHERE user_id = $1`, [userId]),
    p.query(`SELECT COUNT(*)::int AS c FROM playlists WHERE user_id = $1`, [userId]),
    p.query(`SELECT COUNT(*)::int AS c FROM friendships WHERE user_id = $1`, [userId]),
  ]);
  return {
    weekMinutes: Math.round(minutes.rows[0].week_sec / 60),
    totalMinutes: Math.round(minutes.rows[0].total_sec / 60),
    topArtists: topArtists.rows.map((r) => ({
      artist: r.artist,
      minutes: Math.round(r.seconds / 60),
    })),
    likesCount: likes.rows[0].c,
    playlistsCount: playlists.rows[0].c,
    friendsCount: friends.rows[0].c,
  };
}

/** Плейлисты, которыми пользователь поделился (видны друзьям). */
export async function getPublicPlaylists(userId) {
  const { rows } = await getPool().query(
    `SELECT p.id, p.name, COUNT(pt.track_id)::int AS "trackCount"
     FROM playlists p
     LEFT JOIN playlist_tracks pt ON pt.playlist_id = p.id
     WHERE p.user_id = $1 AND p.is_public
     GROUP BY p.id ORDER BY p.created_at DESC`,
    [userId],
  );
  return rows;
}

/** Переключает публичность плейлиста; false, если плейлист чужой. */
export async function setPlaylistPublic(userId, playlistId, isPublic) {
  const { rowCount } = await getPool().query(
    `UPDATE playlists SET is_public = $3 WHERE id = $1 AND user_id = $2`,
    [playlistId, userId, isPublic],
  );
  return rowCount > 0;
}

/** Заявка в друзья по коду: sent | accepted | already | sent_already | not_found | self. */
export async function sendFriendRequest(userId, code) {
  const p = getPool();
  const { rows } = await p.query(
    `SELECT id, display_name AS name, friend_code AS "friendCode"
     FROM users WHERE friend_code = $1`,
    [code.toLowerCase().trim()],
  );
  const friend = rows[0];
  if (!friend) return { status: "not_found" };
  if (friend.id === userId) return { status: "self" };
  const fr = await p.query(
    `SELECT 1 FROM friendships WHERE user_id = $1 AND friend_id = $2`,
    [userId, friend.id],
  );
  if (fr.rowCount > 0) return { status: "already", friend };
  // Встречная заявка (он уже просился к нам) — принимаем её сразу.
  const inc = await p.query(
    `SELECT id FROM friend_requests WHERE from_user = $1 AND to_user = $2`,
    [friend.id, userId],
  );
  if (inc.rowCount > 0) {
    await acceptFriendRequest(userId, inc.rows[0].id);
    return { status: "accepted", friend };
  }
  const ins = await p.query(
    `INSERT INTO friend_requests (from_user, to_user) VALUES ($1, $2)
     ON CONFLICT (from_user, to_user) DO NOTHING`,
    [userId, friend.id],
  );
  if (ins.rowCount === 0) return { status: "sent_already", friend };
  return { status: "sent", friend };
}

/** Принятие заявки: только получателем. Дружба становится взаимной. */
export async function acceptFriendRequest(userId, requestId) {
  const p = getPool();
  const client = await p.connect();
  try {
    await client.query("BEGIN");
    const { rows } = await client.query(
      `DELETE FROM friend_requests WHERE id = $1 AND to_user = $2
       RETURNING from_user`,
      [requestId, userId],
    );
    if (rows.length === 0) {
      await client.query("ROLLBACK");
      return null;
    }
    const friendId = rows[0].from_user;
    await client.query(
      `INSERT INTO friendships (user_id, friend_id) VALUES ($1, $2), ($2, $1)
       ON CONFLICT (user_id, friend_id) DO NOTHING`,
      [userId, friendId],
    );
    const { rows: friendRows } = await client.query(
      `SELECT id, display_name AS name, friend_code AS "friendCode" FROM users WHERE id = $1`,
      [friendId],
    );
    await client.query("COMMIT");
    return friendRows[0];
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/** Отклонение заявки (только получателем). */
export async function rejectFriendRequest(userId, requestId) {
  const { rowCount } = await getPool().query(
    `DELETE FROM friend_requests WHERE id = $1 AND to_user = $2`,
    [requestId, userId],
  );
  return rowCount > 0;
}

/** Входящие и исходящие заявки пользователя. */
export async function getFriendRequests(userId) {
  const p = getPool();
  const [incoming, outgoing] = await Promise.all([
    p.query(
      `SELECT r.id, u.display_name AS name, u.friend_code AS "friendCode",
              r.created_at AS "createdAt"
       FROM friend_requests r JOIN users u ON u.id = r.from_user
       WHERE r.to_user = $1 ORDER BY r.created_at DESC`,
      [userId],
    ),
    p.query(
      `SELECT r.id, u.display_name AS name, u.friend_code AS "friendCode",
              r.created_at AS "createdAt"
       FROM friend_requests r JOIN users u ON u.id = r.to_user
       WHERE r.from_user = $1 ORDER BY r.created_at DESC`,
      [userId],
    ),
  ]);
  return { incoming: incoming.rows, outgoing: outgoing.rows };
}

export async function getFriends(userId) {
  const { rows } = await getPool().query(
    `SELECT u.id, u.display_name AS name, u.friend_code AS "friendCode",
            f.created_at AS since
     FROM friendships f JOIN users u ON u.id = f.friend_id
     WHERE f.user_id = $1 ORDER BY f.created_at DESC`,
    [userId],
  );
  return rows;
}

/** Удаление дружбы: обе строки, чтобы друзья исчезли друг у друга. */
export async function removeFriend(userId, friendId) {
  const { rowCount } = await getPool().query(
    `DELETE FROM friendships
     WHERE (user_id = $1 AND friend_id = $2) OR (user_id = $2 AND friend_id = $1)`,
    [userId, friendId],
  );
  return rowCount > 0;
}

/** Профиль друга: null, если viewerId не добавлял friendId в друзья. */
export async function getFriendProfile(viewerId, friendId) {
  const p = getPool();
  const { rows } = await p.query(
    `SELECT u.display_name AS name, u.friend_code AS "friendCode",
            u.last_seen_at AS "lastSeenAt", f.created_at AS since
     FROM friendships f JOIN users u ON u.id = f.friend_id
     WHERE f.user_id = $1 AND f.friend_id = $2`,
    [viewerId, friendId],
  );
  if (rows.length === 0) return null;
  const [stats, publicPlaylists] = await Promise.all([
    getProfileStats(friendId),
    getPublicPlaylists(friendId),
  ]);
  return { user: { id: friendId, ...rows[0] }, stats, publicPlaylists };
}

/** Своя страница профиля: пользователь + код + статистика + плейлисты + друзья + заявки. */
export async function getOwnProfile(userId) {
  const p = getPool();
  const { rows } = await p.query(
    `SELECT id, email, display_name AS name, friend_code AS "friendCode", created_at
     FROM users WHERE id = $1`,
    [userId],
  );
  if (rows.length === 0) return null;
  const [stats, publicPlaylists, friends, friendRequests] = await Promise.all([
    getProfileStats(userId),
    getPublicPlaylists(userId),
    getFriends(userId),
    getFriendRequests(userId),
  ]);
  return { user: rows[0], stats, publicPlaylists, friends, friendRequests };
}

/** Треклист чужого открытого плейлиста: доступен, только если владелец у вас в друзьях. */
export async function getSharedPlaylistTracks(viewerId, playlistId) {
  const p = getPool();
  const { rows: owner } = await p.query(
    `SELECT p.id, p.name
     FROM playlists p
     JOIN friendships f ON f.friend_id = p.user_id AND f.user_id = $2
     WHERE p.id = $1 AND p.is_public`,
    [playlistId, viewerId],
  );
  if (owner.length === 0) return null;
  const { rows } = await p.query(
    `SELECT track_id AS "trackId", track FROM playlist_tracks
     WHERE playlist_id = $1 ORDER BY added_at DESC`,
    [playlistId],
  );
  return { id: owner[0].id, name: owner[0].name, role: "viewer", tracks: rows };
}

// --- Комнаты «Угадай мелодию» ---

/** Создаёт комнату на плейлисте пользователя; null, если плейлист чужой. */
export async function createRoom(userId, name, playlistId) {
  const p = getPool();
  const owner = await p.query(
    `SELECT id FROM playlists WHERE id = $1 AND user_id = $2`,
    [playlistId, userId],
  );
  if (owner.rows.length === 0) return null;
  const { rows } = await p.query(
    `INSERT INTO rooms (owner_id, name, playlist_id) VALUES ($1, $2, $3)
     RETURNING id, name, playlist_id AS "playlistId", is_public AS "isPublic"`,
    [userId, name, playlistId],
  );
  return rows[0];
}

export async function getMyRooms(userId) {
  const { rows } = await getPool().query(
    `SELECT r.id, r.name, r.is_public AS "isPublic",
            p.name AS "playlistName",
            (SELECT COUNT(*) FROM playlist_tracks pt WHERE pt.playlist_id = r.playlist_id)::int AS "trackCount"
     FROM rooms r JOIN playlists p ON p.id = r.playlist_id
     WHERE r.owner_id = $1 ORDER BY r.created_at DESC`,
    [userId],
  );
  return rows;
}

/** Публичные комнаты друзей пользователя. */
export async function getFriendRooms(userId) {
  const { rows } = await getPool().query(
    `SELECT r.id, r.name, u.display_name AS "ownerName",
            p.name AS "playlistName",
            (SELECT COUNT(*) FROM playlist_tracks pt WHERE pt.playlist_id = r.playlist_id)::int AS "trackCount"
     FROM rooms r
     JOIN friendships f ON f.friend_id = r.owner_id AND f.user_id = $1
     JOIN users u ON u.id = r.owner_id
     JOIN playlists p ON p.id = r.playlist_id
     WHERE r.is_public
     ORDER BY r.created_at DESC`,
    [userId],
  );
  return rows;
}

export async function setRoomPublic(userId, roomId, isPublic) {
  const { rowCount } = await getPool().query(
    `UPDATE rooms SET is_public = $3 WHERE id = $1 AND owner_id = $2`,
    [roomId, userId, isPublic],
  );
  return rowCount > 0;
}

export async function deleteRoom(userId, roomId) {
  const { rowCount } = await getPool().query(
    `DELETE FROM rooms WHERE id = $1 AND owner_id = $2`,
    [roomId, userId],
  );
  return rowCount > 0;
}

/** Комната для игры: null без доступа (владелец или is_public + дружба). */
export async function getRoomForPlayer(userId, roomId) {
  const p = getPool();
  const { rows } = await p.query(
    `SELECT r.id, r.name, r.playlist_id, r.owner_id, r.is_public,
            u.display_name AS "ownerName"
     FROM rooms r JOIN users u ON u.id = r.owner_id
     WHERE r.id = $1`,
    [roomId],
  );
  const room = rows[0];
  if (!room) return null;
  if (room.owner_id !== userId) {
    if (!room.is_public) return null;
    const fr = await p.query(
      `SELECT 1 FROM friendships WHERE user_id = $1 AND friend_id = $2`,
      [userId, room.owner_id],
    );
    if (fr.rowCount === 0) return null;
  }
  const { rows: tracks } = await p.query(
    `SELECT track FROM playlist_tracks WHERE playlist_id = $1 ORDER BY added_at`,
    [room.playlist_id],
  );
  return {
    id: room.id,
    name: room.name,
    ownerName: room.ownerName,
    isOwner: room.owner_id === userId,
    tracks: tracks.map((t) => t.track),
  };
}

export async function getLeaderboard(roomId) {
  const { rows } = await getPool().query(
    `SELECT u.display_name AS name, r.guessed, r.missed,
            r.duration_ms AS "durationMs", r.finished_at AS "finishedAt"
     FROM room_results r JOIN users u ON u.id = r.user_id
     WHERE r.room_id = $1
     ORDER BY r.guessed DESC, r.duration_ms ASC`,
    [roomId],
  );
  return rows;
}

/** Сохраняет результат, перезаписывая только если он лучше прежнего. */
export async function saveRoomResult(userId, roomId, { guessed, missed, durationMs, details }) {
  await getPool().query(
    `INSERT INTO room_results (room_id, user_id, guessed, missed, duration_ms, details)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (room_id, user_id) DO UPDATE
       SET guessed = EXCLUDED.guessed,
           missed = EXCLUDED.missed,
           duration_ms = EXCLUDED.duration_ms,
           details = EXCLUDED.details,
           finished_at = now()
       WHERE EXCLUDED.guessed > room_results.guessed
          OR (EXCLUDED.guessed = room_results.guessed
              AND EXCLUDED.duration_ms < room_results.duration_ms)`,
    [roomId, userId, guessed, missed, durationMs, details ? JSON.stringify(details) : null],
  );
}

/** Собственный результат игрока в комнате (с поэтапным разбором). */
export async function getMyRoomResult(userId, roomId) {
  const { rows } = await getPool().query(
    `SELECT guessed, missed, duration_ms AS "durationMs", details
     FROM room_results WHERE room_id = $1 AND user_id = $2`,
    [roomId, userId],
  );
  return rows[0] ?? null;
}

// --- Рекомендательная система: взаимодействия, очередь, выдача ---

export async function enqueueEnrichment(canonicalId) {
  await getPool().query(
    `INSERT INTO enrichment_queue (canonical_id) VALUES ($1)
     ON CONFLICT (canonical_id) DO NOTHING`,
    [canonicalId],
  );
}

/** Апсерт взаимодействия: храним максимальный вес (лайк доминирует). */
export async function upsertInteraction(userId, canonicalId, weight) {
  await getPool().query(
    `INSERT INTO interactions (user_id, canonical_id, weight) VALUES ($1, $2, $3)
     ON CONFLICT (user_id, canonical_id) DO UPDATE
       SET weight = GREATEST(interactions.weight, EXCLUDED.weight), ts = now()`,
    [userId, canonicalId, weight],
  );
}

/**
 * Жёсткая установка веса (в отличие от upsertInteraction с GREATEST —
 * умеет и занижать). Нужна для дизлайков: вес 0 убирает трек из
 * ALS-матрицы (обучение читает WHERE weight > 0), а сама строка
 * исключает его из кандидатов выдачи.
 */
export async function setInteractionWeight(userId, canonicalId, weight) {
  await getPool().query(
    `INSERT INTO interactions (user_id, canonical_id, weight) VALUES ($1, $2, $3)
     ON CONFLICT (user_id, canonical_id) DO UPDATE
       SET weight = EXCLUDED.weight, ts = now()`,
    [userId, canonicalId, weight],
  );
}

/**
 * Обнуление взаимодействия по ключу трека (deezerId или «title|artist»,
 * формат trackKey фронта) — при снятии лайка в ответе есть только trackId.
 * Иначе снятый лайк навсегда оставался бы в interactions с весом 3 и
 * продолжал бы якорем для рекомендаций.
 */
export async function clearInteractionByTrackKey(userId, trackKey) {
  await getPool().query(
    `UPDATE interactions i SET weight = 0, ts = now()
     WHERE i.user_id = $1 AND i.weight > 0 AND i.canonical_id IN (
       SELECT c.canonical_id FROM canonical_tracks c
       WHERE c.card->>'deezerId' = $2
          OR ((c.card->>'title') || '|' || (c.card->>'artist')) = $2
     )`,
    [userId, trackKey],
  );
}

/** Готовые рекомендации: карточки canonical + обоснование.
 *  Если выдача устарела (старше RECS_TTL_H) — пересчитываем онлайн. */
const RECS_TTL_H = 6;

export async function getRecommendations(userId, limit = 20) {
  const p = getPool();
  const stale = await p.query(
    `SELECT bool_or(generated_at < now() - interval '1 hour' * $2) AS old,
            count(*) AS n
     FROM recommendations WHERE user_id = $1`,
    [userId, RECS_TTL_H],
  );
  const { old, n } = stale.rows[0];
  if (Number(n) === 0 || old === true) {
    // Пользователь без взаимодействий — пересчитывать нечего.
    const has = await p.query(
      "SELECT 1 FROM interactions WHERE user_id = $1 AND weight > 0 LIMIT 1",
      [userId],
    );
    if (has.rows[0]) await shakeRecommendations(userId, limit);
  }
  const { rows } = await p.query(
    `SELECT c.card, r.score, r.reason
     FROM recommendations r
     JOIN canonical_tracks c ON c.canonical_id = r.canonical_id
     WHERE r.user_id = $1
     ORDER BY r.score DESC
     LIMIT $2`,
    [userId, limit],
  );
  return rows
    .map((r) => {
      const card = typeof r.card === "string" ? JSON.parse(r.card) : r.card;
      return card ? { ...card, reason: r.reason ?? null } : null;
    })
    .filter((c) => c && c.title && c.artist);
}

/**
 * Ленивая гидрация карточек: треки из ListenBrainz имеют только
 * «исполнитель + название», карточку (обложка, альбом, deezerId)
 * добираем поиском в Deezer и кэшируем в canonical_tracks.card.
 */
async function hydrateCards(canonicalIds) {
  if (canonicalIds.length === 0) return;
  const p = getPool();
  const { rows } = await p.query(
    `SELECT c.canonical_id, c.title, a.primary_name AS artist
     FROM canonical_tracks c
     JOIN artists_canon a ON a.artist_id = c.artist_id
     WHERE c.canonical_id = ANY($1::uuid[]) AND c.card IS NULL`,
    [canonicalIds],
  );
  const hydrateOne = async (row) => {
    try {
      const hits = await searchTracksDeezer(`${row.artist} ${row.title}`, 1);
      const t = hits[0];
      if (!t) return;
      const card = {
        title: row.title,
        artist: row.artist,
        album: t.album ?? null,
        date: null,
        coverUrl: t.coverUrl ?? null,
        deezerId: t.deezerId ?? null,
        durationMs: t.durationMs ?? null,
      };
      await p.query(
        "UPDATE canonical_tracks SET card = $2 WHERE canonical_id = $1",
        [row.canonical_id, JSON.stringify(card)],
      );
    } catch {
      // Deezer недоступен или не нашёл — оставляем card=NULL.
    }
  };
  // Пачками по 5, чтобы не упереться в rate limit Deezer.
  for (let i = 0; i < rows.length; i += 5) {
    await Promise.all(rows.slice(i, i + 5).map(hydrateOne));
  }
}

/**
 * Онлайн-пересчёт рекомендаций («Встряхнуть»): для каждого лайкнутого
 * трека (с ALS-фактором) берём пул до 120 соседей из поддержанного пула
 * (item_factors_lfm.supported — треки с >=5 слушателями; у 1–2-слушательных
 * факторы вырождаются), исключая треки предыдущей выдачи, и из каждого пула
 * случайно сэмплируем 15 кандидатов (эпсилон-жадно: 80% — из ближайших
 * 15 оставшихся, 20% — из остальных). Благодаря случайности и исключению
 * прошлой выдачи каждое «встряхивание» даёт заметно новый набор.
 * Карточки лениво гидрачим через Deezer, списки сливаем round-robin
 * в случайном порядке — так в выдаче представлен каждый вкус пользователя.
 * Ограничение: не больше 2 треков одного исполнителя.
 * Обоснование = лайк, из окрестности которого взят трек.
 * Возвращает свежую выдачу или null, если лайков с факторами нет.
 */
export async function shakeRecommendations(userId, limit = 20) {
  const p = getPool();
  const likes = await p.query(
    `SELECT i.canonical_id, c.card->>'title' AS title, c.card->>'artist' AS artist
     FROM interactions i
     JOIN item_factors_lfm l ON l.canonical_id = i.canonical_id
     JOIN canonical_tracks c ON c.canonical_id = i.canonical_id
     WHERE i.user_id = $1 AND i.weight > 0
     ORDER BY i.weight DESC, i.ts DESC
     LIMIT 10`,
    [userId],
  );
  if (likes.rows.length === 0) return null;

  // Предыдущая выдача исключается — иначе детерминированный пересчёт
  // возвращал бы те же треки, и «встряхивание» ничего бы не меняло.
  const prev = await p.query(
    "SELECT canonical_id FROM recommendations WHERE user_id = $1",
    [userId],
  );
  const prevIds = prev.rows.map((r) => r.canonical_id);

  const PER_LIKE = 120;
  const SAMPLE_PER_LIKE = 15;
  const fetchLists = async (excludePrev) => {
    const lists = [];
    for (const like of likes.rows) {
      const { rows } = await p.query(
        `SELECT l.canonical_id, 1 - (l.factor <=> f.factor) AS score
         FROM item_factors_lfm l
         CROSS JOIN (SELECT factor FROM item_factors_lfm
                     WHERE canonical_id = $1) f
         WHERE l.supported
           AND l.canonical_id <> $1
           AND l.canonical_id NOT IN (
             SELECT canonical_id FROM interactions WHERE user_id = $2)
           AND l.canonical_id <> ALL($4::uuid[])
         ORDER BY l.factor <=> f.factor
         LIMIT $3`,
        [like.canonical_id, userId, PER_LIKE, excludePrev ? prevIds : []],
      );
      lists.push({ like, items: rows });
    }
    return lists;
  };

  // Эпсилон-жадный сэмплинг: 80% — из ближайших 15 оставшихся, 20% — из хвоста.
  const sampleList = (items, count) => {
    const pool = [...items];
    const out = [];
    while (pool.length > 0 && out.length < count) {
      const topSize = Math.min(SAMPLE_PER_LIKE, pool.length);
      const useTop = pool.length <= topSize || Math.random() < 0.8;
      const lo = useTop ? 0 : topSize;
      const hi = useTop ? topSize : pool.length;
      out.push(pool.splice(lo + Math.floor(Math.random() * (hi - lo)), 1)[0]);
    }
    return out;
  };

  const buildPicked = async (excludePrev) => {
    const lists = (await fetchLists(excludePrev)).map((l) => ({
      like: l.like,
      items: sampleList(l.items, SAMPLE_PER_LIKE),
    }));

    // Карточки есть только у малой части ALS-пула — гидрачим отобранные.
    const toHydrate = [
      ...new Set(lists.flatMap((l) => l.items.map((r) => r.canonical_id))),
    ];
    await hydrateCards(toHydrate);
    const withCards = await p.query(
      `SELECT canonical_id, card->>'artist' AS artist
       FROM canonical_tracks
       WHERE canonical_id = ANY($1::uuid[]) AND card IS NOT NULL`,
      [toHydrate],
    );
    const artistById = new Map(withCards.rows.map((r) => [r.canonical_id, r.artist]));

    // Round-robin по лайкам в случайном порядке: каждый вкус представлен,
    // ≤2 треков на исполнителя.
    const order = lists.map((_, i) => i);
    for (let i = order.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      [order[i], order[j]] = [order[j], order[i]];
    }
    const picked = [];
    const used = new Set();
    const artistCount = new Map();
    const cursors = lists.map(() => 0);
    let added = true;
    while (picked.length < limit && added) {
      added = false;
      for (const li of order) {
        if (picked.length >= limit) break;
        const list = lists[li];
        while (cursors[li] < list.items.length) {
          const cand = list.items[cursors[li]];
          cursors[li] += 1;
          const artist = artistById.get(cand.canonical_id);
          if (!artist || used.has(cand.canonical_id)) continue;
          const key = artist.toLowerCase();
          if ((artistCount.get(key) ?? 0) >= 2) continue;
          used.add(cand.canonical_id);
          artistCount.set(key, (artistCount.get(key) ?? 0) + 1);
          picked.push({
            ...cand,
            reason: { title: list.like.title, artist: list.like.artist },
          });
          added = true;
          break;
        }
      }
    }
    return picked;
  };

  let picked = await buildPicked(true);
  // Если исключение прошлой выдачи исчерпало пул — показываем повторы,
  // это лучше, чем пустая выдача.
  if (picked.length === 0 && prevIds.length > 0) {
    picked = await buildPicked(false);
  }
  if (picked.length === 0) return null;

  await p.query("DELETE FROM recommendations WHERE user_id = $1", [userId]);
  const result = [];
  for (const row of picked) {
    await p.query(
      `INSERT INTO recommendations (user_id, canonical_id, score, reason)
       VALUES ($1, $2, $3, $4)`,
      [userId, row.canonical_id, row.score, JSON.stringify(row.reason)],
    );
    result.push({ canonicalId: row.canonical_id, score: row.score, reason: row.reason });
  }
  return result;
}

// --- Режим «Волна» (recsys_spec.md §5.8) ---

const WAVE_CANDIDATES = 50;
const WAVE_TOP = 15;

// Сеансовое состояние волны (in-memory, живёт до перезапуска или сброса):
// boost — «далее: понравилось», их окрестности чаще попадают в ленту;
// avoid — «далее: не понравилось», их окрестности выталкиваются из ленты.
const waveSessions = new Map();

function waveSession(userId) {
  if (!waveSessions.has(userId)) {
    waveSessions.set(userId, { boost: [], avoid: [] });
  }
  return waveSessions.get(userId);
}

/** Сброс сеанса волны (вызывается при открытии «Моей волны»). */
export function resetWaveSession(userId) {
  waveSessions.delete(userId);
}

function parseFactor(v) {
  return String(v).replace(/^\[|\]$/g, "").split(",").map(Number);
}

function cosineDist(a, b) {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return 1 - dot / (Math.sqrt(na) * Math.sqrt(nb) || 1);
}

/**
 * Следующий трек волны: выбираем случайный ориентир (лайк из interactions
 * или сеансовый «понравилось») и берём соседа из его ALS-окрестности
 * (пул поддержанных треков, >= 5 слушателей), без уже слышанного
 * (interactions + wave_events за 7 дней). Кандидаты, близкие к сеансовым
 * «не понравилось» (< 0.2 по косинусу), отбрасываются. Эпсилон-жадный
 * выбор: 80% — случайный из top-15 соседей, 20% — из 16..50.
 * Карточка выбранного трека догидрачивается через Deezer.
 */
/**
 * Подбор следующего трека волны при заданных сеансовых boost/avoid.
 * Чистая функция: ничего не персистит, безопасна для симуляции исходов.
 */
async function wavePick(userId, boost, avoid, excludeIds = []) {
  const p = getPool();
  const likes = await p.query(
    `SELECT i.canonical_id
     FROM interactions i
     JOIN item_factors_lfm l ON l.canonical_id = i.canonical_id
     WHERE i.user_id = $1 AND i.weight > 0`,
    [userId],
  );
  const likeIds = likes.rows.map((r) => r.canonical_id);
  if (boost.length > 0) {
    const boostRows = await p.query(
      `SELECT canonical_id FROM item_factors_lfm
       WHERE canonical_id = ANY($1::uuid[])`,
      [boost],
    );
    likeIds.push(...boostRows.rows.map((r) => r.canonical_id));
  }
  if (likeIds.length === 0) return null;

  // Факторы сеансовых «не понравилось» для отсева близких кандидатов.
  let avoidFactors = [];
  if (avoid.length > 0) {
    const avoidRows = await p.query(
      `SELECT factor FROM item_factors_lfm
       WHERE canonical_id = ANY($1::uuid[])`,
      [avoid],
    );
    avoidFactors = avoidRows.rows.map((r) => parseFactor(r.factor));
  }

  // Несколько попыток: у выбранного трека может не найтись карточка.
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const likeId = likeIds[Math.floor(Math.random() * likeIds.length)];
    const { rows } = await p.query(
      `SELECT l.canonical_id, l.factor, c.card
       FROM item_factors_lfm l
       CROSS JOIN (SELECT factor FROM item_factors_lfm
                   WHERE canonical_id = $1) f
       JOIN canonical_tracks c ON c.canonical_id = l.canonical_id
       WHERE l.supported
         AND l.canonical_id <> $1
         AND l.canonical_id <> ALL($3::uuid[])
         AND l.canonical_id NOT IN (
           SELECT canonical_id FROM interactions WHERE user_id = $2)
         AND l.canonical_id NOT IN (
           SELECT canonical_id FROM wave_events
           WHERE user_id = $2 AND ts > now() - interval '7 days')
       ORDER BY l.factor <=> f.factor
       LIMIT $4`,
      [likeId, userId, [...avoid, ...excludeIds], WAVE_CANDIDATES],
    );
    if (rows.length === 0) continue;
    // Отсев кандидатов, близких к сеансовым «не понравилось».
    const filtered = avoidFactors.length === 0
      ? rows
      : rows.filter((r) => {
          const f = parseFactor(r.factor);
          return avoidFactors.every((af) => cosineDist(f, af) >= 0.2);
        });
    if (filtered.length === 0) continue;
    const top = filtered.slice(0, WAVE_TOP);
    const rest = filtered.slice(WAVE_TOP);
    const pickFrom = rest.length > 0 && Math.random() < 0.2 ? rest : top;
    const row = pickFrom[Math.floor(Math.random() * pickFrom.length)];
    let card = typeof row.card === "string" ? JSON.parse(row.card) : row.card;
    if (!card) {
      await hydrateCards([row.canonical_id]);
      const fresh = await p.query(
        "SELECT card FROM canonical_tracks WHERE canonical_id = $1",
        [row.canonical_id],
      );
      card = fresh.rows[0]?.card ?? null;
      if (typeof card === "string") card = JSON.parse(card);
    }
    if (card?.title && card?.artist) {
      return { canonicalId: row.canonical_id, ...card };
    }
  }
  return null;
}

export async function getWaveNext(userId) {
  const session = waveSession(userId);
  return wavePick(userId, session.boost, session.avoid);
}

/** Симулирует применение сеансового действия к boost/avoid (без записи). */
function waveApplyAction(boost, avoid, canonicalId, action) {
  if (action === "session_like") return { boost: [...boost, canonicalId], avoid };
  if (action === "session_dislike") return { boost, avoid: [...avoid, canonicalId] };
  return { boost, avoid };
}

/**
 * Префетч волны: для текущего трека просчитывает следующий трек для каждого
 * из трёх исходов («понравилось» / нейтрально / «не понравилось»), симулируя
 * сеансовые boost/avoid. Ничего не персистит — реальное событие клиент шлёт
 * после выбора через /api/wave/event.
 */
export async function getWavePrefetch(userId, canonicalId) {
  const session = waveSession(userId);
  const result = { like: null, neutral: null, dislike: null };
  await Promise.all(
    [
      ["like", "session_like"],
      ["neutral", "session_neutral"],
      ["dislike", "session_dislike"],
    ].map(async ([key, action]) => {
      const sim = waveApplyAction(session.boost, session.avoid, canonicalId, action);
      result[key] = await wavePick(userId, sim.boost, sim.avoid, [canonicalId]);
    }),
  );
  return result;
}

/** Событие волны: play/like/skip — персистентные (лайк и скип дублируются
 *  в interactions). Сеансовые session_like/session_dislike дополнительно
 *  пишутся в interactions (слабый лайк 1.0 / дизлайк 0) и влияют на ALS
 *  при следующем переобучении; session_neutral — только play (само
 *  прослушивание в interactions пишет /api/listen с весом-долей).
 *  Сеансовые boost/avoid по-прежнему правят только текущий сеанс волны. */
export async function addWaveEvent(userId, canonicalId, action) {
  const session = waveSession(userId);
  if (action === "session_like") {
    session.boost.push(canonicalId);
    await getPool().query(
      "INSERT INTO wave_events (user_id, canonical_id, action) VALUES ($1, $2, 'play')",
      [userId, canonicalId],
    );
    await upsertInteraction(userId, canonicalId, 1.0);
    return;
  }
  if (action === "session_dislike") {
    session.avoid.push(canonicalId);
    await getPool().query(
      "INSERT INTO wave_events (user_id, canonical_id, action) VALUES ($1, $2, 'play')",
      [userId, canonicalId],
    );
    await setInteractionWeight(userId, canonicalId, 0);
    return;
  }
  if (action === "session_neutral") {
    await getPool().query(
      "INSERT INTO wave_events (user_id, canonical_id, action) VALUES ($1, $2, 'play')",
      [userId, canonicalId],
    );
    return;
  }
  await getPool().query(
    "INSERT INTO wave_events (user_id, canonical_id, action) VALUES ($1, $2, $3)",
    [userId, canonicalId, action],
  );
  if (action === "like") {
    await upsertInteraction(userId, canonicalId, 3.0);
    await enqueueEnrichment(canonicalId);
  } else if (action === "skip") {
    await upsertInteraction(userId, canonicalId, 0);
  }
}

// --- Мессенджер (личные чаты между друзьями, WebSocket) ---

/** Дружба — обязательное условие переписки. */
export async function areFriends(a, b) {
  const { rowCount } = await getPool().query(
    "SELECT 1 FROM friendships WHERE user_id = $1 AND friend_id = $2",
    [a, b],
  );
  return rowCount > 0;
}

export async function addMessage(senderId, recipientId, kind, body, payload) {
  const { rows } = await getPool().query(
    `INSERT INTO messages (sender_id, recipient_id, kind, body, payload)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING id, sender_id AS "senderId", kind, body, payload,
               created_at AS "createdAt", read_at AS "readAt"`,
    [senderId, recipientId, kind, body ?? null, payload ? JSON.stringify(payload) : null],
  );
  return rows[0];
}

/** История переписки (обе стороны), последние limit сообщений по возрастанию. */
export async function getConversation(userId, friendId, limit = 100) {
  const { rows } = await getPool().query(
    `SELECT id, sender_id AS "senderId", kind, body, payload,
            created_at AS "createdAt", read_at AS "readAt"
     FROM messages
     WHERE (sender_id = $1 AND recipient_id = $2)
        OR (sender_id = $2 AND recipient_id = $1)
     ORDER BY created_at DESC, id DESC
     LIMIT $3`,
    [userId, friendId, limit],
  );
  return rows.reverse();
}

/** Список бесед: по каждому другу — последнее сообщение и непрочитанные. */
export async function getConversationList(userId) {
  const { rows } = await getPool().query(
    `SELECT u.id AS "friendId", u.display_name AS name,
            u.friend_code AS "friendCode",
            u.last_seen_at AS "lastSeenAt",
            lm.kind AS "lastKind", lm.body AS "lastBody",
            lm.payload AS "lastPayload",
            lm.created_at AS "lastAt", lm.sender_id AS "lastSenderId",
            COALESCE(un.cnt, 0)::int AS "unreadCount"
     FROM friendships f
     JOIN users u ON u.id = f.friend_id
     LEFT JOIN LATERAL (
       SELECT kind, body, payload, created_at, sender_id
       FROM messages m
       WHERE (m.sender_id = $1 AND m.recipient_id = u.id)
          OR (m.sender_id = u.id AND m.recipient_id = $1)
       ORDER BY m.created_at DESC, m.id DESC LIMIT 1
     ) lm ON true
     LEFT JOIN LATERAL (
       SELECT count(*) AS cnt FROM messages m
       WHERE m.sender_id = u.id AND m.recipient_id = $1 AND m.read_at IS NULL
     ) un ON true
     WHERE f.user_id = $1
     ORDER BY lm.created_at DESC NULLS LAST, u.display_name`,
    [userId],
  );
  return rows;
}

/** Отметить входящие от друга прочитанными; возвращает число обновлённых. */
export async function markConversationRead(userId, friendId) {
  const { rowCount } = await getPool().query(
    `UPDATE messages SET read_at = now()
     WHERE sender_id = $2 AND recipient_id = $1 AND read_at IS NULL`,
    [userId, friendId],
  );
  return rowCount;
}

// ============================================================
// ДВЕ НОВЫЕ ФУНКЦИИ ДЛЯ db.mjs
// Вставь их ВСТАВКОЙ после функции markConversationRead
// (сразу после её закрывающей скобки `}` и строки `return rowCount; }`,
// перед строкой `export async function getUnreadTotal(userId) {`).
// Именно так, как у тебя сейчас в файле — смотри вывод выше:
//   ... return rowCount;
//   }
//
//   >>> ВСТАВИТЬ ОБЕ ФУНКЦИИ СЮДА <<<
//
//   export async function getUnreadTotal(userId) {
// ============================================================

/** Удалить СВОЁ сообщение (жёстко — строка убирается из базы,
    история и список переписок его больше не покажут).
    Возвращает { id, to } — id удалённого и id получателя (для WS-пуша
    собеседнику), либо null, если сообщение не найдено или чужое. */
export async function deleteMessage(userId, messageId) {
  const { rows } = await getPool().query(
    `DELETE FROM messages
     WHERE id = $1 AND sender_id = $2
     RETURNING id, recipient_id AS "to"`,
    [messageId, userId],
  );
  return rows[0] ?? null;
}

/** Отредактировать СВОЁ текстовое сообщение.
    Возвращает обновлённое сообщение (включая recipient_id AS "to"
    для WS-пуша собеседнику), либо null, если сообщение не найдено,
    чужое или не текстовое. */
export async function editMessage(userId, messageId, body) {
  const { rows } = await getPool().query(
    `UPDATE messages SET body = $3
     WHERE id = $1 AND sender_id = $2 AND kind = 'text'
     RETURNING id,
               sender_id AS "senderId",
               recipient_id AS "to",
               kind,
               body,
               payload,
               created_at AS "createdAt",
               read_at AS "readAt"`,
    [messageId, userId, body],
  );
  return rows[0] ?? null;
}

export async function getUnreadTotal(userId) {
  const { rows } = await getPool().query(
    `SELECT count(*)::int AS cnt FROM messages
     WHERE recipient_id = $1 AND read_at IS NULL`,
    [userId],
  );
  return rows[0].cnt;
}

/** «Был(а) в сети»: отметка активности (WS connect/disconnect мессенджера). */
export async function touchLastSeen(userId) {
  await getPool().query("UPDATE users SET last_seen_at = now() WHERE id = $1", [
    userId,
  ]);
}

/**
 * Шаринг плейлиста в чате: владелец или участник совместного плейлиста.
 * Плейлист становится публичным — как при кнопке «Поделиться».
 */
export async function sharePlaylist(userId, playlistId) {
  const p = getPool();
  const { rows } = await p.query(
    `SELECT id, name, is_public AS "isPublic", (user_id = $2) AS "isOwner"
     FROM playlists WHERE id = $1`,
    [playlistId, userId],
  );
  const pl = rows[0];
  if (!pl) return null;
  if (!pl.isOwner) {
    const m = await p.query(
      "SELECT 1 FROM playlist_members WHERE playlist_id = $1 AND user_id = $2",
      [playlistId, userId],
    );
    if (m.rowCount === 0) return null;
  }
  if (!pl.isPublic) {
    await p.query("UPDATE playlists SET is_public = true WHERE id = $1", [playlistId]);
  }
  return { id: pl.id, name: pl.name };
}

/** Шаринг комнаты в чате: только владелец; комната становится публичной. */
export async function shareRoom(userId, roomId) {
  const p = getPool();
  const { rows } = await p.query(
    `SELECT id, name, is_public AS "isPublic"
     FROM rooms WHERE id = $1 AND owner_id = $2`,
    [roomId, userId],
  );
  const room = rows[0];
  if (!room) return null;
  if (!room.isPublic) {
    await p.query("UPDATE rooms SET is_public = true WHERE id = $1", [roomId]);
  }
  return { id: room.id, name: room.name };
}
