"""
Воркер обогащения рекомендательной системы (recsys_spec.md §5.3).

Цикл: poll enrichment_queue (FOR UPDATE SKIP LOCKED) -> yt-dlp (bestaudio)
-> ffmpeg (wav 44.1k mono) -> essentia (tempo/key/mode/energy/danceability)
-> track_features (status=done) -> аудио удаляется.

Режимы:
  python worker.py enrich-loop   — бесконечный poll (CMD в Docker)
  python worker.py enrich-once   — разобрать очередь и выйти (для тестов)
  python worker.py train-loop    — бутстрап датасета ListenBrainz при первом
                                   запуске + переобучение ALS: проверка каждые
                                   10 мин, запуск при росте взаимодействий

Rate-limit: один воркер + пауза с джиттером между задачами (YouTube банит
при агрессивном скачивании). Ошибки: backoff next_retry_at = now + 2^attempts
минут; attempts >= 5 -> status=dead.
"""

import os
import random
import subprocess
import sys
import tempfile
import time

import numpy as np
import psycopg

DB_URL = os.environ["DATABASE_URL"]
YT_DLP = os.environ.get("YT_DLP_PATH", "yt-dlp")
MEDIA_DIR = os.environ.get("MEDIA_DIR", "/data/media")

MAX_ATTEMPTS = 5
POLL_IDLE_SEC = 15
RATE_LIMIT_RANGE = (3.0, 8.0)  # пауза между задачами, сек


def fetch_task(conn):
    """Берёт одну pending-задачу и помечает её running."""
    with conn.cursor() as cur:
        cur.execute(
            """
            UPDATE enrichment_queue q SET status = 'running'
            WHERE q.canonical_id = (
              SELECT q2.canonical_id FROM enrichment_queue q2
              WHERE q2.status = 'pending' AND q2.next_retry_at <= now()
              ORDER BY q2.next_retry_at
              FOR UPDATE SKIP LOCKED
              LIMIT 1
            )
            RETURNING q.canonical_id
            """
        )
        row = cur.fetchone()
        if not row:
            return None
        canonical_id = row[0]
        cur.execute(
            """
            SELECT c.title, a.primary_name
            FROM canonical_tracks c
            JOIN artists_canon a ON a.artist_id = c.artist_id
            WHERE c.canonical_id = %s
            """,
            (canonical_id,),
        )
        title, artist = cur.fetchone()
    return canonical_id, title, artist


def download_audio(title, artist, workdir):
    """yt-dlp: ищет «artist - title» на YouTube, качает bestaudio.
    Возвращает (путь к файлу, video_id)."""
    query = f"{title} - {artist}"
    out_tmpl = os.path.join(workdir, "%(id)s.%(ext)s")
    before = set(os.listdir(workdir))
    proc = subprocess.run(
        [
            YT_DLP,
            f"ytsearch1:{query}",
            "-f", "bestaudio/best",
            "--no-playlist",
            "--no-cache-dir",
            "--js-runtimes", "node",
            "-o", out_tmpl,
        ],
        capture_output=True,
        text=True,
        timeout=300,
    )
    if proc.returncode != 0:
        raise RuntimeError(f"yt-dlp: {proc.stderr.strip()[-400:]}")
    new_files = [n for n in os.listdir(workdir) if n not in before and not n.endswith(".part")]
    if not new_files:
        raise RuntimeError("yt-dlp: файл не найден после скачивания")
    name = new_files[0]
    return os.path.join(workdir, name), os.path.splitext(name)[0]


def to_wav(src, workdir):
    wav = os.path.join(workdir, "audio.wav")
    proc = subprocess.run(
        ["ffmpeg", "-y", "-i", src, "-ar", "44100", "-ac", "1", wav],
        capture_output=True,
        text=True,
        timeout=120,
    )
    if proc.returncode != 0:
        raise RuntimeError(f"ffmpeg: {proc.stderr.strip()[:300]}")
    return wav


def extract_features(wav):
    """essentia: tempo/key/mode/energy/danceability.

    Сырые значения — шкалирование на этапе обучения (StandardScaler).
    acousticness/valence/mood_vec/embedding требуют essentia-tensorflow
    моделей — оставлены NULL (v2, см. спеку §4.4).
    """
    from essentia.standard import (
        Danceability,
        Energy,
        KeyExtractor,
        Loudness,
        MonoLoader,
        RhythmExtractor2013,
    )

    audio = MonoLoader(filename=wav, sampleRate=44100)()
    if len(audio) < 44100:
        raise RuntimeError("аудио короче секунды")

    bpm, _confidence, _estimates, _bpm_intervals, _peaks = RhythmExtractor2013()(audio)
    key, scale, _strength = KeyExtractor()(audio)
    danceability, _dcd = Danceability()(audio)
    loudness = Loudness()(audio)
    frame_size, hop = 2048, 1024
    frames = [
        audio[i : i + frame_size]
        for i in range(0, len(audio) - frame_size, hop)
    ]
    energies = [Energy()(f) for f in frames]
    return {
        "tempo": float(bpm),
        "key": key,
        "mode": scale,
        "energy": float(np.mean(energies)) if energies else None,
        "danceability": float(danceability),
        "valence": float(loudness),  # громкость как прокси — до v2-моделей
    }


def save_features(conn, canonical_id, feats, video_id):
    with conn.cursor() as cur:
        cur.execute(
            """
            INSERT INTO track_features
              (canonical_id, tempo, key, mode, energy, danceability, valence,
               enrichment_status, source_video_id)
            VALUES (%s, %s, %s, %s, %s, %s, %s, 'done', %s)
            ON CONFLICT (canonical_id) DO UPDATE SET
              tempo = EXCLUDED.tempo,
              key = EXCLUDED.key,
              mode = EXCLUDED.mode,
              energy = EXCLUDED.energy,
              danceability = EXCLUDED.danceability,
              valence = EXCLUDED.valence,
              enrichment_status = 'done',
              source_video_id = EXCLUDED.source_video_id,
              updated_at = now()
            """,
            (
                canonical_id,
                feats["tempo"],
                feats["key"],
                feats["mode"],
                feats["energy"],
                feats["danceability"],
                feats["valence"],
                video_id,
            ),
        )


def mark_failed(conn, canonical_id, error):
    with conn.cursor() as cur:
        cur.execute(
            """
            UPDATE enrichment_queue SET
              status = CASE WHEN attempts + 1 >= %s THEN 'dead' ELSE 'pending' END,
              attempts = attempts + 1,
              next_retry_at = now() + (interval '1 minute' * power(2, attempts)),
              last_error = %s
            WHERE canonical_id = %s
            """,
            (MAX_ATTEMPTS, error[:500], canonical_id),
        )
        cur.execute(
            """
            INSERT INTO track_features (canonical_id, enrichment_status)
            VALUES (%s, 'failed')
            ON CONFLICT (canonical_id) DO UPDATE
              SET enrichment_status = 'failed', updated_at = now()
            """,
            (canonical_id,),
        )


def mark_done(conn, canonical_id):
    with conn.cursor() as cur:
        cur.execute(
            "UPDATE enrichment_queue SET status = 'done' WHERE canonical_id = %s",
            (canonical_id,),
        )


def process_task(conn, task):
    canonical_id, title, artist = task
    print(f"[enrich] {title} — {artist} ({canonical_id})", flush=True)
    with tempfile.TemporaryDirectory(dir=MEDIA_DIR if os.path.isdir(MEDIA_DIR) else None) as workdir:
        src, video_id = download_audio(title, artist, workdir)
        wav = to_wav(src, workdir)
        feats = extract_features(wav)
        save_features(conn, canonical_id, feats, video_id)
        mark_done(conn, canonical_id)
    print(f"[enrich] done: bpm={feats['tempo']:.1f} key={feats['key']} {feats['mode']}", flush=True)


def main():
    mode = sys.argv[1] if len(sys.argv) > 1 else "enrich-loop"
    if mode == "train-loop":
        train_loop()
        return
    os.makedirs(MEDIA_DIR, exist_ok=True)
    conn = None
    reset_done = False
    while True:
        try:
            if conn is None or conn.closed:
                conn = psycopg.connect(DB_URL, autocommit=True)
            if not reset_done:
                # сброс задач, оставшихся в running после прошлого падения/рестарта
                with conn.cursor() as cur:
                    cur.execute(
                        "UPDATE enrichment_queue SET status='pending' WHERE status='running'"
                    )
                reset_done = True
            task = fetch_task(conn)
        except Exception as err:
            print(f"[enrich] ошибка poll: {err}", flush=True)
            try:
                conn and conn.close()
            except Exception:
                pass
            conn = None
            time.sleep(POLL_IDLE_SEC)
            continue
        if not task:
            if mode == "enrich-once":
                print("[enrich] очередь пуста, выход", flush=True)
                return
            time.sleep(POLL_IDLE_SEC)
            continue
        try:
            process_task(conn, task)
        except Exception as err:
            print(f"[enrich] ошибка: {err}", flush=True)
            mark_failed(conn, task[0], str(err))
        if mode == "enrich-once":
            continue
        time.sleep(random.uniform(*RATE_LIMIT_RANGE))


# --- train-loop: фоновое переобучение ALS (recsys_spec.md §5.4) ---

TRAIN_LOOP_EVERY_SEC = 600  # проверка каждые 10 минут
TRAIN_GROWTH_TRIGGER = 1.0  # переобучаем при любом росте взаимодействий
TRAIN_STATE_FILE = os.path.join(MEDIA_DIR, ".train_state.json")
LB_DIR = os.environ.get("LB_DIR", "/data/datasets/listenbrainz")


def interactions_size():
    with psycopg.connect(DB_URL, autocommit=True) as conn, conn.cursor() as cur:
        cur.execute("SELECT (SELECT count(*) FROM interactions) +"
                    " (SELECT count(*) FROM external_interactions)")
        return cur.fetchone()[0]


def ensure_lb_data():
    """Бутстрап при первом запуске: если внешних событий нет — скачиваем
    дамп ListenBrainz (если его нет на диске) и импортируем через import_lb.py.
    Повторный импорт не выполняется — иначе play_count удвоились бы."""
    import glob

    with psycopg.connect(DB_URL, autocommit=True) as conn, conn.cursor() as cur:
        cur.execute("SELECT EXISTS (SELECT 1 FROM information_schema.tables"
                    " WHERE table_name = 'external_interactions')")
        if not cur.fetchone()[0]:
            return
        cur.execute("SELECT count(*) FROM external_interactions")
        if cur.fetchone()[0] > 0:
            return
    if not glob.glob(os.path.join(LB_DIR, "**", "*.parquet"), recursive=True):
        print("[train] датасет не найден — скачиваю дамп ListenBrainz", flush=True)
        subprocess.run([sys.executable, "import_lb.py", "download"], check=True)
    print("[train] импортирую ListenBrainz (import_lb.py)...", flush=True)
    subprocess.run([sys.executable, "import_lb.py"], check=True)


def train_loop():
    """Раз в TRAIN_LOOP_EVERY_SEC запускает train.py all, если данные выросли.
    Запись факторов и выдачи в train.py атомарна (одна транзакция) — модель
    доступна без простоя, пока идёт переобучение."""
    import json

    bootstrapped = False
    while True:
        try:
            if not bootstrapped:
                ensure_lb_data()
                bootstrapped = True
            size = interactions_size()
            last = 0
            if os.path.exists(TRAIN_STATE_FILE):
                with open(TRAIN_STATE_FILE) as f:
                    last = json.load(f).get("size", 0)
            if size >= max(1, last * TRAIN_GROWTH_TRIGGER):
                print(f"[train] {last} -> {size} событий, запускаю обучение", flush=True)
                subprocess.run([sys.executable, "train.py", "all"], check=False)
                os.makedirs(MEDIA_DIR, exist_ok=True)
                with open(TRAIN_STATE_FILE, "w") as f:
                    json.dump({"size": size, "ts": time.time()}, f)
            else:
                print(f"[train] роста нет ({last} -> {size}), пропуск", flush=True)
        except Exception as err:
            print(f"[train] ошибка: {err}", flush=True)
        time.sleep(TRAIN_LOOP_EVERY_SEC)


if __name__ == "__main__":
    main()
