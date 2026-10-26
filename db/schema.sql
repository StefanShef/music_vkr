-- Схема БД музыкального агрегатора.
-- Применяется приложением при старте (lib/db.mjs), идемпотентна.

CREATE TABLE IF NOT EXISTS artists (
  id         SERIAL PRIMARY KEY,
  name       TEXT NOT NULL UNIQUE,
  photo_url  TEXT
);

CREATE TABLE IF NOT EXISTS albums (
  id            SERIAL PRIMARY KEY,
  title         TEXT NOT NULL,
  artist_id     INTEGER NOT NULL REFERENCES artists(id) ON DELETE CASCADE,
  release_mbid  TEXT,          -- MBID релиза в MusicBrainz (у чарта Deezer нет)
  cover_url     TEXT,
  cover_source  TEXT,          -- 'caa' | 'deezer'
  release_date  TEXT,
  UNIQUE (title, artist_id)
);

CREATE TABLE IF NOT EXISTS tracks (
  id           SERIAL PRIMARY KEY,
  mbid         TEXT UNIQUE,    -- MBID записи MusicBrainz; NULL для чарта Deezer
  title        TEXT NOT NULL,
  artist_id    INTEGER NOT NULL REFERENCES artists(id) ON DELETE CASCADE,
  album_id     INTEGER REFERENCES albums(id) ON DELETE SET NULL,
  duration_ms  INTEGER,
  source       TEXT NOT NULL,  -- 'musicbrainz' | 'deezer-chart'
  rank         INTEGER,        -- позиция в чарте Deezer
  score        INTEGER,        -- релевантность поиска MusicBrainz
  audio_path   TEXT,           -- путь к скачанному mp3, если скачан
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (title, artist_id, source)
);
