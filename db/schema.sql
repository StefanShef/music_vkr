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

-- --- Аккаунты, лайки, плейлисты ---

CREATE TABLE IF NOT EXISTS users (
  id            SERIAL PRIMARY KEY,
  email         TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  display_name  TEXT NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS sessions (
  token      TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS likes (
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  track_id   TEXT NOT NULL,        -- Deezer ID или ключ 'title|artist'
  track      JSONB NOT NULL,       -- снапшот карточки трека
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, track_id)
);

CREATE TABLE IF NOT EXISTS playlists (
  id         SERIAL PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS playlist_tracks (
  playlist_id INTEGER NOT NULL REFERENCES playlists(id) ON DELETE CASCADE,
  track_id    TEXT NOT NULL,
  track       JSONB NOT NULL,
  added_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (playlist_id, track_id)
);

-- Совместные плейлисты: друзья-участники с правами на добавление и
-- удаление треков. Владелец (playlists.user_id) имеет оба права всегда
-- и строкой здесь не хранится.
CREATE TABLE IF NOT EXISTS playlist_members (
  playlist_id INTEGER NOT NULL REFERENCES playlists(id) ON DELETE CASCADE,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  can_add     BOOLEAN NOT NULL DEFAULT true,
  can_remove  BOOLEAN NOT NULL DEFAULT false,
  added_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (playlist_id, user_id)
);

-- --- Социальный модуль: коды дружбы, друзья, статистика прослушивания ---

-- Уникальный 8-символьный код (hex) для добавления в друзья.
-- Коды для уже существующих пользователей проставляет backfill в lib/db.mjs.
ALTER TABLE users ADD COLUMN IF NOT EXISTS friend_code TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS users_friend_code_key ON users (friend_code);

-- «Был(а) в сети»: обновляется при WS-подключении/отключении мессенджера.
ALTER TABLE users ADD COLUMN IF NOT EXISTS last_seen_at TIMESTAMPTZ;

-- Плейлист, которым пользователь поделился (виден друзьям в профиле).
ALTER TABLE playlists ADD COLUMN IF NOT EXISTS is_public BOOLEAN NOT NULL DEFAULT false;

-- Дружба взаимная, но начинается с заявки: from_user просится к to_user.
-- При принятии заявка удаляется, а в friendships пишутся обе строки.
CREATE TABLE IF NOT EXISTS friend_requests (
  id         SERIAL PRIMARY KEY,
  from_user  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  to_user    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (from_user, to_user),
  CHECK (from_user <> to_user)
);

-- Дружба односторонняя на уровне хранения (viewer -> owner); взаимность
-- обеспечивается парой строк, создаваемой при принятии заявки.
CREATE TABLE IF NOT EXISTS friendships (
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  friend_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, friend_id),
  CHECK (user_id <> friend_id)
);

-- --- Мессенджер (WebSocket) ---

-- Личные сообщения между друзьями; беседа = пара (sender, recipient).
-- kind: text (body), track/playlist/room (payload jsonb).
CREATE TABLE IF NOT EXISTS messages (
  id           BIGSERIAL PRIMARY KEY,
  sender_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  recipient_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind         TEXT NOT NULL DEFAULT 'text'
               CHECK (kind IN ('text','track','playlist','room')),
  body         TEXT,
  payload      JSONB,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  read_at      TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS messages_pair_idx ON messages
  (LEAST(sender_id, recipient_id), GREATEST(sender_id, recipient_id), created_at);
CREATE INDEX IF NOT EXISTS messages_unread_idx ON messages (recipient_id)
  WHERE read_at IS NULL;

-- События прослушивания: по ним считаются минуты за неделю и топ исполнителей.
CREATE TABLE IF NOT EXISTS listening_events (
  id          BIGSERIAL PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  track_id    TEXT NOT NULL,
  track       JSONB NOT NULL,        -- снапшот карточки трека
  seconds     INTEGER NOT NULL CHECK (seconds > 0 AND seconds <= 600),
  listened_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS listening_events_user_time
  ON listening_events (user_id, listened_at);

-- --- Комнаты «Угадай мелодию» ---

-- Комната привязана к плейлисту создателя; is_public открывает её друзьям.
CREATE TABLE IF NOT EXISTS rooms (
  id          SERIAL PRIMARY KEY,
  owner_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  playlist_id INTEGER NOT NULL REFERENCES playlists(id) ON DELETE CASCADE,
  is_public   BOOLEAN NOT NULL DEFAULT false,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Лучший результат каждого игрока: сортировка лидерборда —
-- guessed DESC, duration_ms ASC.
CREATE TABLE IF NOT EXISTS room_results (
  room_id     INTEGER NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  guessed     INTEGER NOT NULL,
  missed      INTEGER NOT NULL,
  duration_ms INTEGER NOT NULL,
  finished_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (room_id, user_id)
);

-- Поэтапный разбор прохождения: [{title, artist, ms}] — ms = время на
-- угадывание трека (null — не угадал). Показывается на экране результатов.
ALTER TABLE room_results ADD COLUMN IF NOT EXISTS details JSONB;

-- --- Рекомендательная система (recsys_spec.md) ---

CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- kNN по HNSW: дефолтный ef_search=40 при 600k+ векторах с массовыми
-- дублями факторов (вырожденные ALS-факторы холодных треков) находил
-- слишком мало кандидатов — после фильтров выдача схлопывалась до 1 строки.
-- 400 хватает с запасом, цена — микросекунды на запрос.
ALTER DATABASE musicdb SET hnsw.ef_search = 400;

-- Канонические артисты с алиасами (кириллица/транслит).
CREATE TABLE IF NOT EXISTS artists_canon (
  artist_id    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  primary_name TEXT NOT NULL,
  mbid         TEXT,
  aliases      TEXT[] NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS artists_canon_name_trgm
  ON artists_canon USING gin (primary_name gin_trgm_ops);

-- Канонический трек — запись для рекомендаций; playable deezer_id
-- живёт в external_ids и не теряется при мерже.
CREATE TABLE IF NOT EXISTS canonical_tracks (
  canonical_id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  artist_id            UUID NOT NULL REFERENCES artists_canon(artist_id) ON DELETE CASCADE,
  title                TEXT NOT NULL,
  title_norm           TEXT NOT NULL,
  title_norm_translit  TEXT,
  duration_ms          INTEGER,
  year                 INTEGER,
  genre_ids            INTEGER[] NOT NULL DEFAULT '{}',
  mbid                 TEXT,
  card                 JSONB,          -- снапшот карточки Deezer для выдачи
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS canonical_tracks_norm
  ON canonical_tracks (artist_id, title_norm);
CREATE INDEX IF NOT EXISTS canonical_tracks_mbid
  ON canonical_tracks (mbid) WHERE mbid IS NOT NULL;

-- Маппинг внешних источников на canonical (many-to-one).
CREATE TABLE IF NOT EXISTS external_ids (
  canonical_id UUID NOT NULL REFERENCES canonical_tracks(canonical_id) ON DELETE CASCADE,
  source       TEXT NOT NULL,   -- 'deezer' | 'musicbrainz' | 'lfm1b' | ...
  external_id  TEXT NOT NULL,
  UNIQUE (source, external_id)
);

-- Результат обогащения аудио-фичами (1:1 с canonical_tracks).
CREATE TABLE IF NOT EXISTS track_features (
  canonical_id      UUID PRIMARY KEY REFERENCES canonical_tracks(canonical_id) ON DELETE CASCADE,
  tempo             REAL,
  key               TEXT,
  mode              TEXT,
  energy            REAL,
  danceability      REAL,
  acousticness      REAL,
  valence           REAL,
  mood_vec          REAL[],
  genre_vec         REAL[],
  embedding         vector(1280),
  enrichment_status TEXT NOT NULL DEFAULT 'pending',  -- pending|done|failed|dead
  source_video_id   TEXT,
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Взаимодействия наших пользователей с canonical-треками.
CREATE TABLE IF NOT EXISTS interactions (
  user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  canonical_id UUID NOT NULL REFERENCES canonical_tracks(canonical_id) ON DELETE CASCADE,
  weight       REAL NOT NULL,
  ts           TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, canonical_id)
);

-- Очередь обогащения: воркер берёт pending-задачи.
CREATE TABLE IF NOT EXISTS enrichment_queue (
  canonical_id   UUID PRIMARY KEY REFERENCES canonical_tracks(canonical_id) ON DELETE CASCADE,
  status         TEXT NOT NULL DEFAULT 'pending',  -- pending|running|done|failed|dead
  attempts       INTEGER NOT NULL DEFAULT 0,
  next_retry_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_error     TEXT
);

-- Сомнительные дубли из fuzzy-матчинга — на ручной разбор.
CREATE TABLE IF NOT EXISTS dedup_review (
  id                SERIAL PRIMARY KEY,
  canonical_id_a    UUID NOT NULL REFERENCES canonical_tracks(canonical_id) ON DELETE CASCADE,
  canonical_id_b    UUID NOT NULL REFERENCES canonical_tracks(canonical_id) ON DELETE CASCADE,
  score             REAL,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Модельные артефакты (vector(64) — ALS factors=64).
CREATE TABLE IF NOT EXISTS item_factors_lfm (
  canonical_id UUID PRIMARY KEY REFERENCES canonical_tracks(canonical_id) ON DELETE CASCADE,
  factor       vector(64) NOT NULL
);
-- kNN идёт только по «поддержанным» трекам (item_support.listeners >= 5):
-- это ~4% таблицы. Полный HNSW по 600k+ векторам с массой дублей
-- (вырожденные факторы холодных треков) выдыхался на десятках кандидатов,
-- поэтому индекс частичный, а запросы фильтруют WHERE l.supported.
ALTER TABLE item_factors_lfm ADD COLUMN IF NOT EXISTS supported BOOLEAN NOT NULL DEFAULT false;
DROP INDEX IF EXISTS item_factors_lfm_hnsw;
CREATE INDEX IF NOT EXISTS item_factors_lfm_supported_hnsw
  ON item_factors_lfm USING hnsw (factor vector_cosine_ops) WHERE supported;

-- Поддержка трека: у скольких слушателей (наших + ListenBrainz) он есть.
-- Обновляется офлайн-джобой train.py; нужна, чтобы отсеивать из выдачи
-- треки с 1–2 слушателями — их ALS-факторы вырождаются в шум.
CREATE TABLE IF NOT EXISTS item_support (
  canonical_id UUID PRIMARY KEY REFERENCES canonical_tracks(canonical_id) ON DELETE CASCADE,
  listeners    INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS item_factors_proj (
  canonical_id UUID PRIMARY KEY REFERENCES canonical_tracks(canonical_id) ON DELETE CASCADE,
  factor       vector(64) NOT NULL
);
CREATE INDEX IF NOT EXISTS item_factors_proj_hnsw
  ON item_factors_proj USING hnsw (factor vector_cosine_ops);

CREATE TABLE IF NOT EXISTS user_factors (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  factor  vector(64) NOT NULL
);

-- Готовые рекомендации: офлайн-джоба пишет, Node читает.
-- reason — обоснование («похоже на трек X»), заполняется при генерации.
CREATE TABLE IF NOT EXISTS recommendations (
  user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  canonical_id UUID NOT NULL REFERENCES canonical_tracks(canonical_id) ON DELETE CASCADE,
  score        REAL NOT NULL,
  reason       JSONB,
  generated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, canonical_id)
);
ALTER TABLE recommendations ADD COLUMN IF NOT EXISTS reason JSONB;

-- Взаимодействия из внешних датасетов (ListenBrainz и др.) для ALS.
-- external_user — имя/ид пользователя из дампа, наши users тут не участвуют.
DROP TABLE IF EXISTS lfm_interactions;
CREATE TABLE IF NOT EXISTS external_interactions (
  source        TEXT NOT NULL,
  external_user TEXT NOT NULL,
  canonical_id  UUID NOT NULL REFERENCES canonical_tracks(canonical_id) ON DELETE CASCADE,
  play_count    INTEGER NOT NULL,
  PRIMARY KEY (source, external_user, canonical_id)
);

-- События режима «Волна»: история показов для исключений и онлайн-вектора.
CREATE TABLE IF NOT EXISTS wave_events (
  id           BIGSERIAL PRIMARY KEY,
  user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  canonical_id UUID NOT NULL REFERENCES canonical_tracks(canonical_id) ON DELETE CASCADE,
  action       TEXT NOT NULL CHECK (action IN ('play', 'like', 'skip')),
  ts           TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS wave_events_user_ts ON wave_events (user_id, ts DESC);

-- Посещённые артисты Deezer-краула (resumable BFS).
CREATE TABLE IF NOT EXISTS crawl_artists (
  deezer_artist_id BIGINT PRIMARY KEY,
  crawled_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
