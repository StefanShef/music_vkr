# Спецификация: гибридная рекомендательная модель (ALS + Content-based)

## 1. Общая архитектура

Гибрид: ALS, обученный на внешних данных (ListenBrainz) + контентная проекция
для выравнивания нашего каталога с ALS-пространством.

- **Пользователи**: fold-in в ALS-пространство (или контентное усреднение
  до набора событий)
- **Треки**: ContentEncoder(аудио + метаданные) -> проекция W -> ALS-пространство
- **Скоринг**: score(u, i) = <u, W·x_content(i)> (скалярное произведение)

Ключевая идея: ALS обучается на паттернах прослушивания пользователей
ListenBrainz (~100k пользователей после субсемпла) — наши пользователи такие же
слушатели, поэтому коллаборативные знания переносятся. Наших треков в
ListenBrainz мало, поэтому их вектора получаются через проекцию контентных
фичей в обученное ALS-пространство (это и решает cold start трека). Наших
пользователей в ListenBrainz нет — их вектора получаются fold-in'ом (см. §5).
Собственные взаимодействия добавляются в обучающую матрицу по мере накопления.

Аудио не хранится: скачивается из YouTube, превращается в фичи, удаляется.
Хромапринты не используются (затратно). Дедуп — только метаданными.

Терминология: это НЕ двухбашенная сеть с совместным обучением — это ALS
+ регрессионная проекция контентных фичей в факторное пространство.

## 2. Стек и интеграция с текущим проектом

Система встраивается в существующий стек (Node.js + Express + PostgreSQL +
Docker Compose), новых экосистем не вводим:

- **БД**: наша PostgreSQL. Recsys-таблицы живут рядом с существующими;
  `user_id` в interactions — это `users.id` из нашей auth-таблицы.
  Отдельной recsys-таблицы users НЕТ.
- **Векторный поиск**: расширение **pgvector** в той же PostgreSQL
  (обогащённых треков тысячи/десятки тысяч — FAISS избыточен; pgvector
  комфортно работает до единиц миллионов векторов).
- **Очередь обогащения**: таблица `enrichment_queue` в PostgreSQL +
  фоновой воркер. Celery/RQ/Redis НЕ используем.
- **Python-воркер**: отдельный сервис в docker-compose (свой контейнер,
  Python + essentia + implicit + yt-dlp + ffmpeg). Читает очередь и
  таблицы из PostgreSQL, пишет фичи/вектора/рекомендации обратно.
  Node-сервер Python не вызывает — только читает готовые результаты из БД.
- **Сервинг**: обучение и top-N отбор выполняются офлайн-джобой; Node
  отдаёт их через `GET /api/recommendations` (чтение из БД, без
  вычислений на запросе).

## 3. Датасеты

| Датасет | Назначение | Почему |
|---|---|---|
| Deezer API | Каталог + собственные взаимодействия + краул пула | Основной источник |
| ListenBrainz full export (свободный дамп, MBID, таймстемпы) | Обучение ALS (перенос коллаборативных знаний) | Без регистрации, свежие данные, MBID-мост к нашему каталогу |
| MusicBrainz weekly dump | Справочник сущностей + алиасы (кириллица/транслит) | Решает проблему транслитерации в дедупе |
| Discogs dump | Жанры/стили (богаче Deezer, особенно для русской музыки) | Фичи для контентной модели |
| Last.fm API (track.getTopTags) — опционально, v2 | Теги настроения/сцены | Докрутка после MVP |

Известный риск внешних данных: чужие паттерны прослушиваний не совпадают
с текущим чартом Deezer. Смягчается тем, что: (а) в скоринге участвуют наши
треки через контентную проекцию; (б) свои взаимодействия дообучают ALS
по мере накопления.

## 4. Схема данных

### 4.1 artists_canon (канонические артисты; НЕ путать с существующей artists)
- artist_id (uuid)
- primary_name, sort_name
- mbid (nullable)
- aliases[] — все варианты имени (включая кириллицу и транслит)

### 4.2 canonical_tracks
- canonical_id (uuid)
- artist_id -> artists_canon
- title (как в основном источнике)
- title_norm, title_norm_translit (нормализованные для матчинга)
- duration_ms
- year (nullable)
- genre_ids[] (Deezer + MB + Discogs, множественные)
- mbid (nullable)

Важно: canonical — это запись для РЕКОМЕНДАЦИЙ. Воспроизводится всегда
конкретный внешний трек: ссылка canonical_id -> playable deezer_id хранится
в external_ids и не теряется при мерже (дедуп объединяет записи для
скоринга, но каждая версия/live/remix остаётся играбельной).

### 4.3 external_ids (маппинг внешних источников, many-to-one)
- canonical_id
- source ENUM(deezer, musicbrainz, lfm1b, ...)
- external_id
- UNIQUE(source, external_id)

### 4.4 track_features (1:1 с canonical_tracks, результат обогащения)
- canonical_id
- tempo (BPM), key, mode
- energy, danceability, acousticness, valence — предобученные модели
  **Essentia** (CPU-friendly, готовые классификаторы; самообучение
  не требуется)
- mood_vec (вероятности по осям настроения — essentia mood models)
- genre_vec (мультихот жанров/стилей)
- audio_emb (эмбеддинг essentia-discogs; CLAP/MERT — опционально, v2)
- embedding вектор -> колонка vector(1280) (pgvector)
- enrichment_status ENUM(pending, done, failed, dead)
- source_video_id (YouTube id для возможного повторного скачивания)

### 4.5 interactions
- user_id -> users.id (наша auth-таблица), canonical_id
- weight — см. §5.2
- ts
- UNIQUE(user_id, canonical_id) — апсерт последним весом

### 4.6 enrichment_queue
- canonical_id, status ENUM(pending, running, done, failed, dead),
  attempts, next_retry_at, last_error
- Источник треков на обогащение: взаимодействия, выдачи, популярное.

### 4.7 Модельные артефакты (в PostgreSQL)
- user_factors (user_id -> vector(64)) — fold-in в ALS-пространство LFM-1b
- item_factors_lfm (canonical_id -> vector(64)) — ALS-факторы треков
  ListenBrainz, заматченных в canonical
- item_factors_proj (canonical_id -> vector(64)) — W·x_content для всех
  обогащённых треков (pgvector-индекс для top-N)
- projection_W — матрица/веса MLP проекции (хранится как файл-артефакт,
  версионируется)

## 5. Пайплайны

### 5.1 Ингест и дедуп (при появлении трека из Deezer)
1. Нормализация: lowercase, NFKD, удалить «feat.», «(live)» и т.п.
2. Транслитерация рус->лат и лат->рус (ICU/anytransliteration)
3. Резолв артиста: полнотекстовый поиск по artists_canon.aliases
   (индекс pg_trgm). Блокировки по первой букве НЕТ — она ломается на
   кириллице/латинице («Валентин Стрыкало» vs «Valentin Struikalo»).
   Не найден -> новый канонический артист.
4. Каскад матчинга трека:
   a. MBID совпал -> auto-merge
   b. точное (title_norm + artist_id) И длительность ±5 сек -> auto-merge
   c. fuzzy: sim(title) + w1·|Δduration| + w2·|Δyear| -> только
      review-очередь (таблица dedup_review), авто-мержа нет
   d. иначе -> новый canonical_track
5. Запись external_ids(deezer, deezer_id) -> canonical_id

Осторожно с ±5 сек: Deezer и MusicBrainz часто расходятся сильнее
(разные релизы). Поэтому fuzzy-матчинг не автоматический.

### 5.2 Веса взаимодействий
Источник — наши listening_events (секунды) и likes:
- weight = min(seconds_sum / duration_s, 1.0) агрегированно по треку
- лайк: жёсткий буст ×3
- негативный сигнал: skip (прослушано <15% длительности) -> вес 0
  и трек в explicit excludes для выдачи
- ALS на ListenBrainz использует их нативный вес:
  1 + alpha·log(1 + play_count)

### 5.3 Обогащение (воркер: poll enrichment_queue в PostgreSQL)
Трек со status=pending и next_retry_at <= now():
1. yt-dlp: поиск «artist - title», выбор наилучшего битрейта
2. ffmpeg -> wav 16kHz mono
3. essentia: tempo/key/mode, energy/danceability/acousticness/valence,
   mood_vec, audio_emb
4. Удаление аудиофайла, status=done

Rate-limiting: воркер один, пауза между задачами + джиттер (YouTube
банит при агрессивном скачивании); backoff при ошибках, attempts <= N,
после чего status=dead.

### 5.4 Обучение ALS
- Матрица: пользователи ListenBrainz × canonical_tracks (после матчинга
  по recording MBID через external_ids; у LB-событий есть artist/title/MBID —
  матчим тем же каскадом §5.1)
- Наши interactions добавляются в матрицу поверх (веса §5.2)
- implicit ALS: factors=64 (старт), alpha=40, reg=0.01, iters=15-20
- Результат: item_factors_lfm (только треки с взаимодействиями ListenBrainz
  и/или наши), user-факторы внешних пользователей не храним (нужны только
  на обучении)
- Фоновое переобучение: worker в режиме train-loop раз в 6 ч запускает
  полный train, если interactions выросли на +10%

### 5.7 Краул Deezer (наполнение рекомендационного пула)
- `crawl_deezer.mjs` (Node, app-образ): BFS от чартовых артистов
  (/chart → /artist/{id}/top → /artist/{id}/related), глубина 3,
  visited в crawl_artists, плюс жанровые чарты для ширины
- Каждый трек канонизируется с карточкой и встаёт в enrichment_queue;
  фичи догоняет YouTube-воркер (~4 тыс/сутки), пул растёт постепенно
- Лимит цели — параметр (по умолчанию 15000 треков)

### 5.8 Режим «Волна» (персональное радио)
- `GET /api/wave/next`: вектор пользователя (user_factors или контентный
  профиль холодного старта), блендинг с последними волновыми лайками
  (0.6·u + 0.4·mean(likes)), top-300 по косинусу из item_factors_proj
  с карточкой, исключения (interactions + wave_events за 7 дней),
  выбор эпсилон-жадный: 80% из top-50, 20% из 51-300
- `POST /api/wave/event`: play/like/skip → wave_events; like дополнительно
  upsert interactions (вес 3) + enqueueEnrichment, skip — вес 0
- Фронт: автопереход по onended, воспроизведение через /api/stream

### 5.5 Обучение проекции W
- Обучающая выборка: треки-пересечение (есть ALS item-фактор И
  track_features)
- Ridge-регрессия: min ||X·W - V_ALS||^2 + λ||W||^2 (или маленькая MLP)
- Раз в неделю / при смене схемы фичей
- Ограничение подхода: контентная проекция ограничена сверху качеством
  ALS — учитывать при интерпретации метрик.

### 5.6 Сервинг (офлайн top-N + чтение из БД)
1. Офлайн-джоба (ночная): для каждого активного пользователя считает
   u (fold-in/контентный профиль), top-N по pgvector-индексу
   item_factors_proj, фильтрует (слушал, skips), пишет в таблицу
   recommendations(user_id, canonical_id, score, generated_at)
2. Node: `GET /api/recommendations` -> читает готовый список + джойнит
   карточки треков. Никаких вычислений на запросе.

## 6. Cold start

- Трек без взаимодействий: v(i) = W·x(i) сразу после обогащения
- Пользователь: профиль = mean(W·x(liked tracks)); ALS fold-in
  (пересчёт user-фактора при фиксированных item-факторах) после
  ~15-20 событий. До fold-in — чисто контентный профиль.

## 7. Масштаб и ограничения

- Полный каталог Deezer (~120M треков) НЕ обогащаем. Обогащаем: треки
  из взаимодействий, выдач, популярные. Очередь растёт органически.
- Дедуп без фингерпринтов покрывает ~85-95% дублей; остаточный шум
  некритичен для ALS. Fuzzy-сомнительные пары копятся в dedup_review.
- Очередь + один воркер = естественный rate-limiter для YouTube/Last.fm.

## 8. Метрики

- Бейзлайны с первого дня: популярность и item-kNN по контентным фичам —
  гибрид сравниваем с ними, а не сам с собой.
- Офлайн на ListenBrainz (временной holdout): Recall@20, NDCG@20 — измеряет
  ALS-часть и перенос, НЕ конечное качество для наших пользователей.
- Офлайн на своих данных: временной holdout, Recall@20, NDCG@20,
  coverage, intra-list diversity — осмысленно только после порога
  данных (≥5 событий на пользователя у ≥30 пользователей).
- Онлайн (позже): CTR, listen-through rate, A/B.

## 9. Порядок работ

1. Канонический слой: artists_canon/canonical_tracks/external_ids,
   дедуп-каскад, pgvector — фундамент
2. Python-воркер в compose + очередь обогащения + track_features
   (essentia) + контентные рекомендации (mean-профиль + pgvector top-N)
   и эндпоинт /api/recommendations — первая полезная выдача
3. ETL ListenBrainz (матчинг по MBID) -> ALS -> item_factors_lfm
4. Проекция W -> гибридный скоринг -> fold-in пользователей
5. Краул Deezer -> большой пул карточек; режим «Волна» поверх пула
6. Офлайн-метрики против бейзлайнов
7. Опционально: теги last.fm, CLAP/MERT, LTR, A/B
