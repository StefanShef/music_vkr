# База данных, технологии и структура проекта

Подробное описание схемы PostgreSQL (27 таблиц), используемых технологий
и основных файлов музыкального агрегатора.

---

# Часть 1. База данных

PostgreSQL 16 + расширения **pgvector** (векторные типы и HNSW-индексы для
поиска ближайших соседей) и **pg_trgm** (триграммный индекс для
fuzzy-поиска исполнителей). Схема лежит в `db/schema.sql`, применяется
приложением при старте (`lib/db.mjs → initSchema()`), идемпотентна
(`CREATE TABLE IF NOT EXISTS`, `ADD COLUMN IF NOT EXISTS`).

Сущности делятся на шесть групп: каталог, аккаунты, социальный модуль,
игра, канонический слой рекомендаций, модельные артефакты.

## 1.1. Каталог (карточки из внешних API)

### `artists` — исполнители каталога
| Поле | Тип | Назначение |
|---|---|---|
| id | SERIAL PK | внутренний id |
| name | TEXT UNIQUE | имя исполнителя |
| photo_url | TEXT | фото (из Deezer) |

### `albums` — альбомы каталога
| Поле | Тип | Назначение |
|---|---|---|
| id | SERIAL PK | |
| title | TEXT | название |
| artist_id | INT → artists(id) ON DELETE CASCADE | владелец |
| release_mbid | TEXT | MBID релиза MusicBrainz (у чарта Deezer нет) |
| cover_url | TEXT | обложка |
| cover_source | TEXT | `'caa'` (Cover Art Archive) или `'deezer'` — откуда взята обложка |
| release_date | TEXT | дата релиза |

UNIQUE(title, artist_id) — защита от дублей.

### `tracks` — треки каталога
| Поле | Тип | Назначение |
|---|---|---|
| id | SERIAL PK | |
| mbid | TEXT UNIQUE | MBID записи MusicBrainz; NULL для треков чарта Deezer |
| title | TEXT | название |
| artist_id | INT → artists(id) CASCADE | |
| album_id | INT → albums(id) SET NULL | альбом может отсутствовать |
| duration_ms | INT | длительность |
| source | TEXT | `'musicbrainz'` или `'deezer-chart'` |
| rank | INT | позиция в чарте Deezer |
| score | INT | релевантность поиска MusicBrainz |
| audio_path | TEXT | путь к скачанному mp3, если скачан |
| created_at / updated_at | TIMESTAMPTZ | |

UNIQUE(title, artist_id, source).

**Связи:** `albums.artist_id → artists`, `tracks.artist_id → artists`,
`tracks.album_id → albums`. Это «витринный» слой: сюда кэшируются карточки
из MusicBrainz/Deezer, чтобы главная страница не зависела от живых API.

## 1.2. Аккаунты, лайки, плейлисты

### `users`
| Поле | Тип | Назначение |
|---|---|---|
| id | SERIAL PK | |
| email | TEXT UNIQUE | логин |
| password_hash | TEXT | bcrypt-хэш |
| display_name | TEXT | отображаемое имя |
| friend_code | TEXT UNIQUE | 8 hex-символов — код для добавления в друзья (добавлен ALTER'ом, для старых записей есть backfill) |
| last_seen_at | TIMESTAMPTZ NULL | «был(а) в сети»: обновляется при WS-подключении/отключении мессенджера |
| created_at | TIMESTAMPTZ | |

### `sessions`
| Поле | Тип | Назначение |
|---|---|---|
| token | TEXT PK | токен сессии (в cookie) |
| user_id | INT → users CASCADE | |
| expires_at | TIMESTAMPTZ | срок жизни |

### `likes` — «Мне нравится»
| Поле | Тип | Назначение |
|---|---|---|
| user_id | INT → users CASCADE | PK: (user_id, track_id) |
| track_id | TEXT | Deezer ID или синтетический ключ `'title\|artist'` |
| track | JSONB | снапшот карточки трека (чтобы страница лайков не ходила в API) |
| created_at | TIMESTAMPTZ | |

### `playlists`
| Поле | Тип | Назначение |
|---|---|---|
| id | SERIAL PK | |
| user_id | INT → users CASCADE | владелец |
| name | TEXT | |
| is_public | BOOLEAN | «поделиться с друзьями» (добавлено ALTER'ом) |
| created_at | TIMESTAMPTZ | |

Плейлист «Скачанное» создаётся автоматически при скачивании трека.

### `playlist_tracks`
PK (playlist_id, track_id); `track JSONB` — снапшот карточки; `added_at`.

### `playlist_members` — совместные плейлисты
| Поле | Тип | Назначение |
|---|---|---|
| playlist_id | INT → playlists CASCADE | PK: (playlist_id, user_id) |
| user_id | INT → users CASCADE | участник (друг владельца) |
| can_add | BOOLEAN DEFAULT true | право добавлять треки |
| can_remove | BOOLEAN DEFAULT false | право удалять треки |
| added_at | TIMESTAMPTZ | |

Владелец плейлиста строкой здесь не хранится — его права (оба действия,
управление участниками, публичность) неизменны. Права участника владелец
может редактировать в любой момент; участником может стать только друг.
Участники видят совместный плейлист в своём списке наряду со своими.

## 1.3. Социальный модуль

### `friend_requests` — заявки в друзья
| Поле | Назначение |
|---|---|
| id SERIAL PK | |
| from_user / to_user → users CASCADE | заявка направленная; UNIQUE(from_user, to_user), CHECK(from_user <> to_user) |

При принятии заявка удаляется, а в `friendships` пишутся **обе** строки —
дружба становится взаимной. Встречная заявка принимается автоматически.

### `friendships`
PK (user_id, friend_id), CHECK(user_id <> friend_id). Хранение
одностороннее (viewer → owner), взаимность — парой строк.

### `listening_events` — история прослушиваний
| Поле | Назначение |
|---|---|
| id BIGSERIAL PK | |
| user_id → users CASCADE | |
| track_id TEXT, track JSONB | снапшот карточки |
| seconds INT | длительность прослушивания, CHECK(0 < seconds ≤ 600) |
| listened_at | индекс (user_id, listened_at) — статистика «минуты за неделю» и топ исполнителей |

По этой таблице считается мини-статистика профиля.

### `messages` — личные сообщения (мессенджер)
| Поле | Назначение |
|---|---|
| id BIGSERIAL PK | |
| sender_id / recipient_id → users CASCADE | направленное сообщение |
| kind TEXT | `text` / `track` / `playlist` / `room` (CHECK), default `text` |
| body TEXT | текст (для kind=text; до 2000 символов — режется на сервере) |
| payload JSONB | вложение: карточка трека (белый список полей) или `{id, name}` плейлиста/комнаты — id сервер резолвит и проверяет доступ до записи |
| created_at TIMESTAMPTZ | default now() |
| read_at TIMESTAMPTZ NULL | NULL = непрочитано; заполняется при открытии чата получателем |

Индексы: `messages_pair_idx` (LEAST(sender_id, recipient_id),
GREATEST(...), created_at) — история пары в обе стороны;
частичный `messages_unread_idx` (recipient_id) WHERE read_at IS NULL —
счётчики непрочитанных.

Пишется только через WS-хендлер (`lib/chat.mjs`): там проверка дружбы,
санитизация payload и резолв плейлиста/комнаты (`db.sharePlaylist` /
`db.shareRoom` — при шаринге объект автоматически становится публичным).
Чтение — REST (`/api/messages`, `/api/messages/:friendId`).

## 1.4. Игра «Угадай мелодию»

### `rooms`
| Поле | Назначение |
|---|---|
| id SERIAL PK | |
| owner_id → users CASCADE | создатель |
| name TEXT | |
| playlist_id → playlists CASCADE | плейлист, по которому играют |
| is_public BOOLEAN | видна ли друзьям |

### `room_results` — лучший результат игрока в комнате
PK (room_id, user_id); поля `guessed`, `missed`, `duration_ms`,
`finished_at`. Лидерборд: `guessed DESC, duration_ms ASC`.

## 1.5. Канонический слой рекомендаций

Задача слоя — привести «один и тот же» трек из разных источников
(MusicBrainz, Deezer, ListenBrainz, кириллица/транслит) к одной записи.

### `artists_canon` — канонические исполнители
| Поле | Назначение |
|---|---|
| artist_id UUID PK | |
| primary_name TEXT | основное имя; GIN-триграммный индекс для fuzzy-поиска |
| mbid TEXT | |
| aliases TEXT[] | алиасы (транслит, варианты написания) |

### `canonical_tracks` — канонические треки
| Поле | Назначение |
|---|---|
| canonical_id UUID PK | ключ, на который ссылается весь recsys |
| artist_id → artists_canon CASCADE | |
| title / title_norm / title_norm_translit | исходное и нормализованные названия (в т.ч. транслит) |
| duration_ms, year, genre_ids INT[] | метаданные |
| mbid TEXT | частичный индекс WHERE mbid IS NOT NULL |
| card JSONB | снапшот карточки для выдачи (заполняется «гидрацией» через Deezer) |

Индекс (artist_id, title_norm) — основной путь резолва «исполнитель+название».

### `external_ids` — маппинг источников на canonical
(canonical_id → canonical_tracks CASCADE, source, external_id),
UNIQUE(source, external_id). Many-to-one: сколько угодно внешних id
указывают на один канонический трек; playable deezer_id не теряется
при мерже дублей.

### `dedup_review` — сомнительные дубли
(canonical_id_a, canonical_id_b, score) — пары из fuzzy-матчинга
на ручной разбор.

## 1.6. Данные модели

### `interactions` — взаимодействия наших пользователей
PK (user_id, canonical_id). `weight REAL`: 3.0 — лайк, 0 — скип,
промежуточные — доля прослушивания. В ALS входят только weight > 0.

### `external_interactions` — ListenBrainz
PK (source, external_user, canonical_id). `play_count` — число
прослушиваний внешним пользователем. Импортирован один день
инкрементального дампа: 997 540 строк, 25 036 пользователей.

### `track_features` — аудио-признаки (1:1 с canonical_tracks)
| Поле | Назначение |
|---|---|
| tempo, key, mode, energy, danceability, acousticness, valence | признаки Essentia |
| mood_vec REAL[], genre_vec REAL[] | векторные признаки настроения/жанра |
| embedding vector(1280) | эмбеддинг (зарезервировано) |
| enrichment_status | pending → done / failed / dead |
| source_video_id | с какого YouTube-видео сняты признаки |

### `enrichment_queue` — очередь обогащения
(canonical_id PK, status pending|running|done|failed|dead, attempts,
next_retry_at, last_error). Воркер берёт pending-задачи: скачивает трек,
считает признаки, пишет в `track_features`.

## 1.7. Модельные артефакты

### `item_factors_lfm` — ALS-факторы треков
vector(64), 617 419 строк — главный и единственный пул рекомендаций
и «Волны». Колонка `supported BOOLEAN` — флаг «трек с ≥5 слушателями»
(выставляется `train.py` из `item_support`): у редких треков ALS-факторы
вырождаются, поэтому поиск идёт только по supported-строкам. Поверх —
**частичный** HNSW-индекс `item_factors_lfm_supported_hnsw`
(`WHERE supported`, косинус): индексирует ~23k строк вместо 617k,
не раздувается вырожденными дублями и переживает TRUNCATE/COPY при
переобучении (перестраивать его не нужно). Для kNN-запросов выставлено
`hnsw.ef_search = 400` (ALTER DATABASE) — иначе при полном индексе
поиск «выдыхался» на 1–27 кандидатах из 200.

### `item_support` — поддержка трека
(canonical_id PK, listeners INT) — у скольких слушателей (наших + LB)
есть трек. Источник для флага `supported` в `item_factors_lfm`
(порог listeners ≥ 5). Обновляется `train.py`.

### `item_factors_proj` — проекция контентных признаков
vector(64), HNSW. Ridge-проекция аудио-признаков в ALS-пространство —
холодный старт для треков без прослушиваний.

### `user_factors` — ALS-факторы наших пользователей
(user_id PK → users, vector(64)).

### `recommendations` — готовая выдача
PK (user_id, canonical_id); `score`, `reason JSONB` (обоснование
«похоже на …»), `generated_at` (TTL 6 часов — старше → пересчёт).

### `wave_events` — история «Волны»
(user_id, canonical_id, action CHECK IN ('play','like','skip'), ts);
индекс (user_id, ts DESC). Используется для исключения уже слышанного
за 7 дней. Сеансовые оценки волны дополнительно правят `interactions`:
«понравилось» → upsert с весом 1.0, «не понравилось» → жёсткая
перезапись весом 0 (трек исключается и влияет на ALS при ближайшем
переобучении), «нейтрально» → только запись 'play' сюда.

### `crawl_artists` — состояние Deezer-краула
(deezer_artist_id PK, crawled_at) — resumable BFS по графу исполнителей
для наполнения пула треков.

## 1.8. Карта связей (FK)

```
artists ─┬─< albums ─< tracks (>─ artists)
users ─┬─< sessions
       ├─< likes                ┌─< playlists ─< playlist_tracks
       ├─< friend_requests      │    ↑ rooms.playlist_id   └─< playlist_members (>─ users)
       ├─< friendships          ├─< rooms ─< room_results (>─ users)
       ├─< listening_events     │
       ├─< messages (>─ users)  │
       ├─< interactions >───────┼──> canonical_tracks >── artists_canon
       ├─< user_factors         │         ↑
       ├─< wave_events >────────┤         ├─< external_ids
       └─< recommendations >────┤         ├─ track_features (1:1)
                                 │         ├─ enrichment_queue (1:1)
external_interactions >──────────┤         ├─< dedup_review (2 FK)
item_factors_lfm / item_support / item_factors_proj >──┘
```

---

# Часть 2. Технологии

## 2.1. Backend (Node.js 24, Alpine)

| Технология | Версия | Где используется |
|---|---|---|
| Express | 5.2 | HTTP-роутинг (`server.mjs`, ~48 эндпоинтов) |
| ws | 8.23 | WebSocket-мессенджер на `/ws` (`lib/chat.mjs`) |
| pg | 8.23 | драйвер PostgreSQL, пул соединений (`lib/db.mjs`) |
| bcryptjs | 3.0 | хэширование паролей (`lib/auth.mjs`) |
| cookie-parser | 1.4 | сессионные cookie |
| ytmusic-api | 5.3 | поиск трека на YouTube Music («название — исполнитель») |
| youtube-dl-exec / yt-dlp | 3.1 | скачивание и стриминг аудио с YouTube |
| ffmpeg | — | конвертация в mp3 (192 kbps), нарезка 20-сек клипов для игры |
| Biome | — | линтер/форматтер |

## 2.2. ML-воркер (Python 3.12)

| Технология | Назначение |
|---|---|
| implicit | ALS (alternating least squares) на неявных фидбэках — ядро рекомендаций |
| scikit-learn | StandardScaler + Ridge — проекция аудио-признаков в ALS-пространство |
| Essentia | извлечение аудио-признаков (tempo, energy, danceability, valence, key, mode) |
| numpy / scipy | разреженная матрица пользователь×трек (COO/CSR) |
| psycopg 3 | работа с PostgreSQL (включая pgvector-литералы) |
| pyarrow (+pandas) | чтение parquet-дампов ListenBrainz |
| yt-dlp / ffmpeg | скачивание аудио для обогащения |

## 2.3. База данных

- **PostgreSQL 16** — основная СУБД.
- **pgvector** — тип `vector(64)` для ALS-факторов и `vector(1280)` для
  эмбеддингов; HNSW-индексы (`vector_cosine_ops`) дают поиск ближайших
  соседей за миллисекунды на ~620k векторах.
- **pg_trgm** — триграммный GIN-индекс на именах исполнителей
  (fuzzy-матчинг при канонизации).
- **JSONB** — снапшоты карточек треков и обоснования рекомендаций.

## 2.4. Фронтенд

TypeScript (strict mode) + Vite, архитектура Feature-Sliced Design
(`frontend/src`): SPA на одном `index.html`, переключение «вьюх» (главная,
поиск, исполнитель, альбом, лайки, плейлисты, профиль, друзья, комнаты,
игра, волна), воспроизведение через `<audio>`, синхронная подсветка текста
песни по LRC-таймкодам. Слои: `app` (bootstrap, роутер вьюх), `pages`
(12 страниц), `widgets` (шапка с поиском, панель плеера), `features`
(auth, лайки, учёт прослушивания, синхронизация текста, игровые подсказки,
сеанс волны), `entities` (API-клиенты и UI трека/альбома/исполнителя/
плейлиста/пользователя, сессия), `shared` (типизированный fetch-клиент,
DTO, event-bus навигации, утилиты). Импорты разрешены только вниз по слоям;
межстраничная навигация — через события шины `navBus`. Сборка — второй
стадией Dockerfile в `public/dist`.

## 2.5. Инфраструктура

- **Docker Compose**: сервисы `app`, `worker`, `db` (образ
  `pgvector/pgvector:pg16`); volume'ы для `./media` и `./datasets`;
  схема БД применяется при старте приложения.
- Внешние API: MusicBrainz, Cover Art Archive, Deezer, LRCLIB,
  YouTube Music (через ytmusic-api/ytmusicapi), ListenBrainz (дампы).

---

# Часть 3. Основные файлы проекта

## Корень

| Файл | Назначение |
|---|---|
| `server.mjs` | точка входа: все HTTP-эндпоинты (~45), ~720 строк |
| `docker-compose.yml` | три сервиса, volume'ы, сеть |
| `Dockerfile` | образ `app`: Node 24 + Python 3 + ffmpeg + yt-dlp; стадия `frontend-build` собирает фронтенд (Vite) |
| `crawl_deezer.mjs` | краулер графа исполнителей Deezer (наполнение пула треков) |
| `download_mp3.mjs` / `download_mp3.py` | standalone-скрипты скачивания mp3 (прототипы пайплайна) |
| `recsys_spec.md` | спецификация рекомендательной системы |
| `APP_DESCRIPTION.md` | общее описание приложения |

## `lib/` — модули бэкенда

| Файл | Назначение |
|---|---|
| `db.mjs` | слой PostgreSQL: схема, карточки, лайки, плейлисты, друзья, комнаты, сообщения, рекомендации, «Волна» (~1400 строк) |
| `auth.mjs` | регистрация/вход/выход, middleware requireUser |
| `chat.mjs` | WebSocket-мессенджер (`/ws`): авторизация по куке, send/read, presence, heartbeat |
| `canon.mjs` | канонизация: нормализация, транслитерация, дедупликация треков/исполнителей |
| `chart.mjs` | чарт главной: MusicBrainz + Deezer, кэширование в БД |
| `covers.mjs` | обложки: Cover Art Archive → фолбэк Deezer |
| `deezer.mjs` | клиент Deezer API (поиск, артисты, альбомы, топ-треки) |
| `musicbrainz.mjs` | клиент MusicBrainz API |
| `lyrics.mjs` | синхронные тексты из LRCLIB |
| `downloader.mjs` | скачивание/стриминг mp3 (ytmusic-api + yt-dlp + ffmpeg) |

## `frontend/` — фронтенд (TypeScript + FSD)

| Файл | Назначение |
|---|---|
| `index.html` | все «вьюхи» SPA + точка подключения бандла |
| `src/app/main.ts` | bootstrap: регистрация вьюх, подписки навигации, стартовая загрузка |
| `src/app/router.ts` | переключение «вьюх» (`showView`/`isViewVisible`) |
| `src/app/styles.css` | стили |
| `src/pages/*` | 14 страниц: main, artist, album, likes, playlists, playlist, profile, friend, rooms, room, game, wave, messenger, chat |
| `src/widgets/*` | `header` (аккаунт + поиск + бейдж сообщений), `player` (панель плеера: текст, лайк, скачивание, плейлисты) |
| `src/features/*` | auth (+модалка), like-track, listen-tracker, lyrics-sync, search, shake-recs, wave-session, add-to-playlist, download-track, game-guess, messenger (WS-клиент, presence, unread) |
| `src/entities/*` | API-клиенты и UI-срезы: track, artist, album, playlist, user, session, recommendation, wave, room, message |
| `src/shared/*` | `api/` (fetch-клиент, DTO), `lib/` (event-bus, navBus, формат, LRC-парсер, нормализация) |
| `public/dist/` | результат сборки Vite (в образе — из стадии frontend-build) |

## `recsys_worker/` — Python-воркер

| Файл | Назначение |
|---|---|
| `worker.py` | фоновый конвейер обогащения треков аудио-признаками (`enrich-loop`) и автопереобучение (`train-loop`, сервис `trainer`) |
| `train.py` | обучение ALS, ridge-проекция, item_support, top-N; команды: `als`, `projection`, `topn`, `all` |
| `import_lb.py` | импорт parquet-дампов ListenBrainz (батчи 5000, кэш канонизации); при отсутствии дампа скачивает его сам с data.metabrainz.org (команда `download`) |
| `Dockerfile` | образ воркера (python 3.12 + essentia + ffmpeg + yt-dlp) |
| `requirements.txt` | зависимости воркера |

## `db/`

| Файл | Назначение |
|---|---|
| `schema.sql` | вся схема (30 таблиц), идемпотентная |
| `Dockerfile` | образ `db` с pgvector |

## Данные и медиа

| Путь | Назначение |
|---|---|
| `datasets/listenbrainz/` | parquet-инкременты ListenBrainz (один день) |
| `media/` | скачанные mp3 и 20-секундные клипы для игры (`media/clips/`) |
