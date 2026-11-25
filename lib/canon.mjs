/**
 * Канонический слой рекомендательной системы (recsys_spec.md §5.1).
 *
 * Дедуп треков из внешних источников в canonical_tracks:
 * external_ids hit -> MBID -> точный (title + artist + длительность) ->
 * fuzzy (в dedup_review) -> новый canonical.
 */

import { getPool } from "./db.mjs";

// --- Нормализация и транслитерация ---

const RU2LAT = {
  а: "a", б: "b", в: "v", г: "g", д: "d", е: "e", ё: "yo", ж: "zh",
  з: "z", и: "i", й: "y", к: "k", л: "l", м: "m", н: "n", о: "o",
  п: "p", р: "r", с: "s", т: "t", у: "u", ф: "f", х: "kh", ц: "ts",
  ч: "ch", ш: "sh", щ: "shch", ъ: "", ы: "y", ь: "", э: "e", ю: "yu", я: "ya",
};

// Обратная транслитерация: сначала диграфы (длинные совпадения), затем буквы.
const LAT2RU_DIGRAPHS = [
  ["shch", "щ"], ["sch", "щ"], ["zh", "ж"], ["kh", "х"], ["ts", "ц"],
  ["ch", "ч"], ["sh", "ш"], ["yu", "ю"], ["ya", "я"], ["yo", "ё"],
  ["ye", "е"], ["zh", "ж"],
];
const LAT2RU = {
  a: "а", b: "б", c: "к", d: "д", e: "е", f: "ф", g: "г", h: "х",
  i: "и", j: "й", k: "к", l: "л", m: "м", n: "н", o: "о", p: "п",
  q: "к", r: "р", s: "с", t: "т", u: "у", v: "в", w: "в", x: "кс",
  y: "ы", z: "з",
};

export function translitRuToLat(s) {
  return [...s].map((c) => RU2LAT[c] ?? c).join("");
}

export function translitLatToRu(s) {
  let out = s;
  for (const [lat, ru] of LAT2RU_DIGRAPHS) {
    out = out.replaceAll(lat, ru);
  }
  return [...out].map((c) => LAT2RU[c] ?? c).join("");
}

const HAS_CYRILLIC = /[а-яё]/;

/** Нормализация для матчинга: NFKD, lowercase, без скобок/feat./знаков. */
export function normalizeText(s) {
  return (s || "")
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[[(][^\])]*[\])]/g, " ")   // (live), [feat. ...] и т.п.
    .replace(/\b(feat|ft|with)\b.*$/i, " ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Все формы строки для матчинга: норма + оба транслита (дедуп). */
function allForms(norm) {
  const forms = [norm];
  const other = HAS_CYRILLIC.test(norm) ? translitRuToLat(norm) : translitLatToRu(norm);
  if (other !== norm) forms.push(other);
  return forms;
}

// --- Резолв артиста ---

const ARTIST_SIM_THRESHOLD = 0.6;

/**
 * Ищет канонического артиста по алиасам (pg_trgm), иначе создаёт нового.
 * Блокировки по первой букве нет — она ломается на кириллице/латинице.
 */
export async function resolveArtist(name) {
  const p = getPool();
  const norm = normalizeText(name);
  const forms = allFormsOf(name, norm);

  for (const form of forms) {
    const { rows } = await p.query(
      `SELECT artist_id, primary_name,
              (SELECT MAX(similarity(a, $1)) FROM unnest(aliases) a) AS sim
       FROM artists_canon
       WHERE EXISTS (SELECT 1 FROM unnest(aliases) a WHERE a % $1)
       ORDER BY sim DESC LIMIT 1`,
      [form],
    );
    if (rows[0] && rows[0].sim >= ARTIST_SIM_THRESHOLD) {
      return rows[0].artist_id;
    }
  }

  const { rows } = await p.query(
    `INSERT INTO artists_canon (primary_name, aliases) VALUES ($1, $2) RETURNING artist_id`,
    [name, forms],
  );
  return rows[0].artist_id;
}

function allFormsOf(raw, norm) {
  return [...new Set([norm, ...allForms(norm), raw])].filter(Boolean);
}

// --- Канонизация трека ---

const DURATION_TOLERANCE_MS = 5000;
const FUZZY_REVIEW_MIN = 0.45; // ниже — точно новый трек
const FUZZY_REVIEW_MAX = 0.8;  // выше — авто-мерж точным правилом уже поймал бы

/**
 * Приводит трек из внешнего источника к canonical_id.
 * track: { deezerId?, mbid?, title, artist, durationMs?, coverUrl?, ... }
 */
export async function canonizeTrack(track) {
  const p = getPool();

  // 0. Уже видели этот внешний ID.
  if (track.deezerId != null) {
    const hit = await p.query(
      `SELECT canonical_id FROM external_ids WHERE source = 'deezer' AND external_id = $1`,
      [String(track.deezerId)],
    );
    if (hit.rows[0]) return hit.rows[0].canonical_id;
  }

  const artistId = await resolveArtist(track.artist);
  const titleNorm = normalizeText(track.title);
  const titleForms = allForms(titleNorm);
  const durationMs = track.durationMs ?? null;

  // 1. MBID — самый надёжный мердж.
  if (track.mbid) {
    const hit = await p.query(
      `SELECT canonical_id FROM canonical_tracks WHERE mbid = $1`,
      [track.mbid],
    );
    if (hit.rows[0]) {
      await attachExternalIds(hit.rows[0].canonical_id, track);
      return hit.rows[0].canonical_id;
    }
  }

  // 2. Точный матч: тот же артист, нормализованный title, длительность ±5с.
  const exact = await p.query(
    `SELECT canonical_id FROM canonical_tracks
     WHERE artist_id = $1
       AND (title_norm = ANY($2) OR title_norm_translit = ANY($2))
       AND (duration_ms IS NULL OR $3::int IS NULL
            OR ABS(duration_ms - $3) <= $4)
     LIMIT 1`,
    [artistId, titleForms, durationMs, DURATION_TOLERANCE_MS],
  );
  if (exact.rows[0]) {
    await attachExternalIds(exact.rows[0].canonical_id, track);
    return exact.rows[0].canonical_id;
  }

  // 3. Fuzzy: похожий title у того же артиста — в review-очередь,
  //    но canonical всё равно создаём (авто-мержа нет).
  const fuzzy = await p.query(
    `SELECT canonical_id, similarity(title_norm, $2) AS sim
     FROM canonical_tracks
     WHERE artist_id = $1 AND title_norm % $2
       AND (duration_ms IS NULL OR $3::int IS NULL
            OR ABS(duration_ms - $3) <= $4)
     ORDER BY sim DESC LIMIT 1`,
    [artistId, titleNorm, durationMs, DURATION_TOLERANCE_MS],
  );

  // 4. Новый canonical.
  const card = {
    deezerId: track.deezerId ?? null,
    title: track.title,
    artist: track.artist,
    album: track.album ?? null,
    date: track.date ?? null,
    durationMs: track.durationMs ?? null,
    coverUrl: track.coverUrl ?? null,
  };
  const { rows } = await p.query(
    `INSERT INTO canonical_tracks
       (artist_id, title, title_norm, title_norm_translit, duration_ms, year, mbid, card)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     RETURNING canonical_id`,
    [
      artistId,
      track.title,
      titleNorm,
      titleForms[1] ?? null,
      durationMs,
      track.date ? Number(String(track.date).slice(0, 4)) || null : null,
      track.mbid ?? null,
      JSON.stringify(card),
    ],
  );
  const canonicalId = rows[0].canonical_id;
  await attachExternalIds(canonicalId, track);

  if (fuzzy.rows[0] && fuzzy.rows[0].sim >= FUZZY_REVIEW_MIN && fuzzy.rows[0].sim < FUZZY_REVIEW_MAX) {
    await p.query(
      `INSERT INTO dedup_review (canonical_id_a, canonical_id_b, score) VALUES ($1, $2, $3)`,
      [canonicalId, fuzzy.rows[0].canonical_id, fuzzy.rows[0].sim],
    );
  }

  return canonicalId;
}

async function attachExternalIds(canonicalId, track) {
  const p = getPool();
  if (track.deezerId != null) {
    await p.query(
      `INSERT INTO external_ids (canonical_id, source, external_id)
       VALUES ($1, 'deezer', $2) ON CONFLICT (source, external_id) DO NOTHING`,
      [canonicalId, String(track.deezerId)],
    );
  }
}
