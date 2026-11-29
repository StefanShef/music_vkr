"""
Импорт ListenBrainz в canonical-слой (recsys_spec.md §5.4).

Дамп свободный, регистрация не нужна. Использование:
  python import_lb.py            — если parquet-файлов нет, дамп скачивается
                                   сам, затем выполняется импорт
  python import_lb.py download   — только скачать дамп в LB_DIR
Источник: https://data.metabrainz.org/pub/musicbrainz/listenbrainz/incremental/
(полные дневные дампы — каталоги с суффиксом 000003, tar ~500 МБ).

Логика: стриминг parquet через pyarrow (окно — последние DAYS дней),
агрегация play_count по (user_id, запись) в памяти. Канонические записи
создаются БАТЧАМИ по BATCH_SIZE (artists_canon -> canonical_tracks ->
обратное чтение id), взаимодействия — executemany в external_interactions.
Матчинг: recording MBID -> (норм. артист, норм. title) -> новый canonical
без карточки (учит ALS, в выдачу не попадёт).
В конце — очистка: пользователи вне MIN..MAX прослушиваний и субсемпл
до MAX_USERS случайных.
"""

import os
import sys
import unicodedata
from collections import defaultdict
from datetime import datetime, timedelta, timezone

import psycopg

DB_URL = os.environ["DATABASE_URL"]
LB_DIR = os.environ.get("LB_DIR", "/data/datasets/listenbrainz")
DAYS = int(os.environ.get("LB_DAYS", "730"))
MIN_USER_PLAYS = int(os.environ.get("LB_MIN_PLAYS", "5"))  # инкременты = короткое окно
MAX_USER_PLAYS = 5000
MAX_USERS = 100_000
FLUSH_EVERY = 2_000_000
BATCH_SIZE = 5_000  # батч вставки новых canonical-записей

INDEX_URL = "https://data.metabrainz.org/pub/musicbrainz/listenbrainz/incremental/"


def _fetch(url):
    """GET url -> bytes (urllib, без лишних зависимостей)."""
    import urllib.request

    with urllib.request.urlopen(url, timeout=7200) as resp:
        return resp.read()


def download_dataset():
    """Качает последний ПОЛНЫЙ инкрементальный spark-дамп и распаковывает
    его в LB_DIR. Полные дневные дампы имеют суффикс -000003- (tar ~500 МБ);
    каталоги с -000002- — пустышки (~20 КБ)."""
    import hashlib
    import re
    import tarfile

    html = _fetch(INDEX_URL).decode()
    dirs = re.findall(r'href="(listenbrainz-dump-\d+-\d{8}-\d+-incremental)/"', html)
    if not dirs:
        raise RuntimeError("не удалось разобрать листинг дампов metabrainz")
    ordered = sorted(set(dirs), key=lambda d: int(d.split("-")[2]), reverse=True)
    full = [d for d in ordered if d.endswith("-000003-incremental")]
    chosen = (full or ordered)[0]
    tar_name = chosen.replace("listenbrainz-dump-", "listenbrainz-spark-dump-") + ".tar"
    base = INDEX_URL + chosen + "/"
    print(f"[lb] скачиваю {tar_name}...", flush=True)
    data = _fetch(base + tar_name)
    # Контроль целостности по sha256 из того же каталога.
    sha = _fetch(base + tar_name + ".sha256").decode().split()[0]
    if hashlib.sha256(data).hexdigest() != sha:
        raise RuntimeError("sha256 не сошёлся — дамп повреждён, повторите позже")
    os.makedirs(LB_DIR, exist_ok=True)
    tar_path = os.path.join(LB_DIR, tar_name)
    with open(tar_path, "wb") as f:
        f.write(data)
    print(f"[lb] скачано {len(data) // 2**20} МБ, распаковываю...", flush=True)
    with tarfile.open(tar_path) as tar:
        tar.extractall(LB_DIR, filter="data")  # защита от path traversal
    os.remove(tar_path)
    print("[lb] дамп готов", flush=True)

COLUMNS = ["listened_at", "user_id", "artist_name", "recording_name", "recording_mbid"]


def normalize(s):
    s = unicodedata.normalize("NFKD", (s or "").lower())
    out = []
    for ch in s:
        out.append(ch if ch.isalnum() else " ")
    return " ".join("".join(out).split())


class CanonResolver:
    """Кэши существующих canonical + батчевое создание новых."""

    def __init__(self, conn):
        self.conn = conn
        self.by_mbid = {}    # mbid -> canonical_id
        self.by_pair = {}    # (norm_artist, norm_title) -> canonical_id
        self.artists = {}    # primary_name -> artist_id
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT c.canonical_id, c.mbid, c.title_norm, a.primary_name
                FROM canonical_tracks c JOIN artists_canon a ON a.artist_id = c.artist_id
                """
            )
            for cid, mbid, tnorm, aname in cur.fetchall():
                if mbid:
                    self.by_mbid[mbid] = cid
                self.by_pair[(normalize(aname), tnorm)] = cid
        # primary_name -> artist_id (setdefault: возможны дубли имён).
        with conn.cursor() as cur:
            cur.execute("SELECT artist_id, primary_name FROM artists_canon")
            for aid, name in cur.fetchall():
                self.artists.setdefault(name, aid)

    def lookup(self, pair, mbid):
        """Быстрый поиск без создания. None — надо создавать."""
        if mbid and mbid in self.by_mbid:
            return self.by_mbid[mbid]
        return self.by_pair.get(pair)

    def create_batch(self, pending):
        """pending: {pair: (artist, title, mbid)} — создаёт батчами."""
        pairs = list(pending.items())
        for i in range(0, len(pairs), BATCH_SIZE):
            chunk = pairs[i : i + BATCH_SIZE]
            self._create_chunk(chunk)

    def _create_chunk(self, chunk):
        # 1. Недостающие артисты батчем.
        new_names = sorted({a for _, (a, _, _) in chunk} - self.artists.keys())
        if new_names:
            with self.conn.cursor() as cur:
                cur.executemany(
                    "INSERT INTO artists_canon (primary_name, aliases)"
                    " VALUES (%s, %s)",
                    [(n, [normalize(n)]) for n in new_names],
                )
                cur.execute(
                    "SELECT artist_id, primary_name FROM artists_canon"
                    " WHERE primary_name = ANY(%s)",
                    (new_names,),
                )
                for aid, name in cur.fetchall():
                    self.artists.setdefault(name, aid)

        # 2. Треки батчем.
        with self.conn.cursor() as cur:
            cur.executemany(
                """
                INSERT INTO canonical_tracks (artist_id, title, title_norm, mbid)
                VALUES (%s, %s, %s, %s)
                """,
                [
                    (
                        self.artists[artist],
                        title,
                        pair[1],
                        mbid,
                    )
                    for pair, (artist, title, mbid) in chunk
                ],
            )
            # 3. Обратное чтение id созданных треков.
            cur.execute(
                """
                SELECT x.aname, x.tnorm, c.canonical_id
                FROM (SELECT unnest(%s::text[]) AS aname,
                             unnest(%s::text[]) AS tnorm) x
                JOIN artists_canon a ON a.primary_name = x.aname
                JOIN canonical_tracks c
                  ON c.artist_id = a.artist_id AND c.title_norm = x.tnorm
                """,
                (
                    [a for _, (a, _, _) in chunk],
                    [pair[1] for pair, _ in chunk],
                ),
            )
            got = {}
            for aname, tnorm, cid in cur.fetchall():
                got[(normalize(aname), tnorm)] = cid

        for pair, (_, _, mbid) in chunk:
            cid = got.get(pair)
            if cid:
                self.by_pair[pair] = cid
                if mbid:
                    self.by_mbid[mbid] = cid


def to_epoch(value):
    """listened_at — timestamp (в дампе ListenBrainz без tz, считаем UTC)."""
    if value is None:
        return None
    if isinstance(value, datetime):
        if value.tzinfo is None:
            value = value.replace(tzinfo=timezone.utc)
        return value.timestamp()
    return float(value)


def main():
    cmd = sys.argv[1] if len(sys.argv) > 1 else "import"
    if cmd == "download":
        download_dataset()
        return

    import glob

    import pyarrow.dataset as ds

    files = glob.glob(os.path.join(LB_DIR, "**", "*.parquet"), recursive=True)
    if not files:
        # Дампа на диске нет — скачиваем автоматически.
        download_dataset()
        files = glob.glob(os.path.join(LB_DIR, "**", "*.parquet"), recursive=True)
        if not files:
            print(f"[lb] parquet-файлы не найдены в {LB_DIR} после скачивания", flush=True)
            sys.exit(1)
    print(f"[lb] файлов: {len(files)}", flush=True)
    dataset = ds.dataset(files, format="parquet")
    cutoff = (datetime.now(timezone.utc) - timedelta(days=DAYS)).timestamp()
    print(f"[lb] окно: последние {DAYS} дней", flush=True)

    conn = psycopg.connect(DB_URL, autocommit=True)
    resolver = CanonResolver(conn)
    print(f"[lb] кэш: {len(resolver.by_pair)} canonical, {len(resolver.artists)} артистов", flush=True)

    counts = defaultdict(int)   # (user, pair) -> play_count
    pending = {}                # pair -> (artist, title, mbid) — к созданию
    n_events = 0

    def flush():
        resolver.create_batch(pending)
        pending.clear()
        with conn.cursor() as cur:
            args = []
            for (user, pair), pc in counts.items():
                cid = resolver.by_pair.get(pair)
                if cid:
                    args.append((user, cid, pc))
            cur.executemany(
                """
                INSERT INTO external_interactions
                  (source, external_user, canonical_id, play_count)
                VALUES ('listenbrainz', %s, %s, %s)
                ON CONFLICT (source, external_user, canonical_id)
                DO UPDATE SET play_count = external_interactions.play_count + EXCLUDED.play_count
                """,
                args,
            )
        counts.clear()

    scanner = dataset.scanner(columns=COLUMNS, batch_size=500_000)
    for batch in scanner.to_batches():
        d = batch.to_pydict()
        for ts, user, artist, title, mbid in zip(
            d["listened_at"], d["user_id"], d["artist_name"],
            d["recording_name"], d["recording_mbid"],
        ):
            epoch = to_epoch(ts)
            if epoch is None or epoch < cutoff or user is None or not title:
                continue
            pair = (normalize(artist or ""), normalize(title))
            if resolver.lookup(pair, mbid) is None and pair not in pending:
                pending[pair] = (artist or "", title, mbid)
            counts[(str(user), pair)] += 1
            n_events += 1
            if len(counts) >= FLUSH_EVERY:
                flush()
                print(f"[lb] событий: {n_events}", flush=True)
    flush()
    print(f"[lb] импортировано событий: {n_events}", flush=True)

    # Очистка: слишком мало-/многоактивные пользователи — шум и боты.
    with conn.cursor() as cur:
        cur.execute(
            """
            DELETE FROM external_interactions WHERE source = 'listenbrainz'
              AND external_user IN (
                SELECT external_user FROM external_interactions
                WHERE source = 'listenbrainz'
                GROUP BY external_user
                HAVING SUM(play_count) < %s OR SUM(play_count) > %s
              )
            """,
            (MIN_USER_PLAYS, MAX_USER_PLAYS),
        )
        print(f"[lb] после фильтра по активности: удалено {cur.rowcount}", flush=True)
        cur.execute(
            """
            DELETE FROM external_interactions WHERE source = 'listenbrainz'
              AND external_user IN (
                SELECT external_user FROM (
                  SELECT external_user,
                         ROW_NUMBER() OVER (ORDER BY random()) AS rn
                  FROM (SELECT DISTINCT external_user FROM external_interactions
                        WHERE source = 'listenbrainz') u
                ) s WHERE rn > %s
              )
            """,
            (MAX_USERS,),
        )
        print(f"[lb] после субсемпла до {MAX_USERS}: удалено {cur.rowcount}", flush=True)
        cur.execute(
            "SELECT count(DISTINCT external_user), count(*) FROM external_interactions"
            " WHERE source = 'listenbrainz'"
        )
        users, rows = cur.fetchone()
        print(f"[lb] итог: {users} пользователей, {rows} строк", flush=True)


if __name__ == "__main__":
    main()
