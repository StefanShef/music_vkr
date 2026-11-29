"""
Обучение и сервинг рекомендательной системы (recsys_spec.md §5.4–5.6).

  python train.py als          — ALS на interactions (+ ListenBrainz, если импортирован)
                                 -> item_factors_lfm, user_factors
  python train.py projection   — ridge-проекция контентных фичей в ALS-пространство
                                 -> item_factors_proj для всех обогащённых треков
  python train.py topn         — top-N рекомендаций -> recommendations
  python train.py all          — всё по порядку

Запуск вручную или по расписанию:
  docker compose run --rm worker python train.py all
"""

import json
import os
import sys
import time

import numpy as np
import psycopg
from scipy.sparse import coo_matrix

DB_URL = os.environ["DATABASE_URL"]


def log(msg):
    print(f"[{time.strftime('%H:%M:%S')}] {msg}", flush=True)

ALS_FACTORS = 64
ALS_ALPHA = 40
ALS_REG = 0.01
ALS_ITERS = 15
RIDGE_LAMBDA = 1.0
TOP_N = 20

KEYS = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]
MODES = ["major", "minor"]


def vec_literal(arr):
    """pgvector-литерал '[1,2,...]' из numpy-вектора."""
    return "[" + ",".join(f"{x:.6f}" for x in arr) + "]"


# --- ALS ---

def train_als(conn):
    import implicit

    log("[als] читаем взаимодействия из БД...")
    # Собственные взаимодействия (weight > 0; скипы с weight=0 — негатив,
    # в ALS как позитивный сигнал не включаем).
    with conn.cursor() as cur:
        cur.execute("SELECT user_id, canonical_id, weight FROM interactions WHERE weight > 0")
        own = cur.fetchall()
        # Внешние (ListenBrainz и др.), если импортированы.
        cur.execute(
            "SELECT EXISTS (SELECT 1 FROM information_schema.tables"
            " WHERE table_name = 'external_interactions')"
        )
        has_ext = cur.fetchone()[0]
        ext = []
        if has_ext:
            cur.execute(
                "SELECT external_user, canonical_id, play_count FROM external_interactions"
            )
            ext = cur.fetchall()

    if not own and not ext:
        log("[als] нет взаимодействий — пропуск")
        return

    log(f"[als] прочитано: {len(own)} своих, {len(ext)} внешних; строим матрицу...")

    # Индексы: наши user_id (int) с 0, внешние (строки) — со сдвигом.
    own_users = sorted({u for u, _, _ in own})
    own_user_idx = {u: i for i, u in enumerate(own_users)}
    ext_user_idx = {u: len(own_users) + i for i, u in enumerate(sorted({u for u, _, _ in ext}))}
    item_ids = sorted({c for _, c, _ in own} | {c for _, c, _ in ext}, key=str)
    item_idx = {c: i for i, c in enumerate(item_ids)}

    rows, cols, vals = [], [], []
    for u, c, w in own:
        rows.append(own_user_idx[u])
        cols.append(item_idx[c])
        vals.append(1.0 + ALS_ALPHA * w)
    for u, c, pc in ext:
        rows.append(ext_user_idx[u])
        cols.append(item_idx[c])
        vals.append(1.0 + ALS_ALPHA * np.log1p(pc))

    n_users = len(own_users) + len(ext_user_idx)
    user_item = coo_matrix(
        (vals, (rows, cols)), shape=(n_users, len(item_ids)), dtype=np.float32
    ).tocsr()

    log(f"[als] матрица {n_users} users x {len(item_ids)} items, {len(vals)} событий")
    log(f"[als] старт обучения: {ALS_ITERS} итераций, {ALS_FACTORS} факторов")
    t0 = time.time()
    model = implicit.als.AlternatingLeastSquares(
        factors=ALS_FACTORS,
        regularization=ALS_REG,
        iterations=ALS_ITERS,
        random_state=42,
    )
    model.fit(user_item, show_progress=True)  # implicit >= 0.7 принимает user-item матрицу
    log(f"[als] fit завершён за {(time.time() - t0) / 60:.1f} мин; пишем факторы в БД...")

    # Поддержка треков (число слушателей) считается ДО свопа факторов —
    # флаг supported выставляется в той же транзакции, что и новые факторы.
    with conn.cursor() as cur:
        cur.execute("TRUNCATE item_support")
        cur.execute(
            """
            INSERT INTO item_support (canonical_id, listeners)
            SELECT canonical_id, count(*) FROM (
              SELECT canonical_id FROM external_interactions
              UNION ALL
              SELECT canonical_id FROM interactions WHERE weight > 0
            ) t GROUP BY canonical_id
            """
        )

    # Атомарный своп: TRUNCATE+COPY+user_factors+supported в ОДНОЙ транзакции.
    # Читатели (kNN-выдача главной/волны) видят старую таблицу до COMMIT —
    # модель работает без простоя, пока идёт переобучение. Частичный
    # HNSW-индекс обновляется тем же коммитом.
    with conn.transaction(), conn.cursor() as cur:
        cur.execute("TRUNCATE item_factors_lfm")
        # COPY вместо INSERT'ов — одна команда, без round-trip'ов на строку.
        with cur.copy(
            "COPY item_factors_lfm (canonical_id, factor) FROM STDIN"
        ) as copy:
            for cid, i in item_idx.items():
                copy.write_row((cid, vec_literal(model.item_factors[i])))
        log(f"[als] item_factors_lfm: {len(item_idx)} записей")
        cur.execute("TRUNCATE user_factors")
        for uid, i in own_user_idx.items():
            cur.execute(
                """INSERT INTO user_factors (user_id, factor) VALUES (%s, %s::vector)
                   ON CONFLICT (user_id) DO UPDATE SET factor = EXCLUDED.factor""",
                (uid, vec_literal(model.user_factors[i])),
            )
        # Флаг для частичного HNSW-индекса (kNN только по поддержанным).
        cur.execute(
            """
            UPDATE item_factors_lfm l SET supported = (s.listeners >= 5)
            FROM item_support s
            WHERE s.canonical_id = l.canonical_id
              AND l.supported <> (s.listeners >= 5)
            """
        )
        cur.execute("SELECT count(*) FROM item_support WHERE listeners >= 5")
        log(f"[als] item_support обновлён, треков с >=5 слушателями: {cur.fetchone()[0]}")
    log("[als] факторы записаны")


# --- Проекция контентных фичей в ALS-пространство ---

def feature_vector(row):
    tempo, energy, danceability, loudness, key, mode = row
    base = [tempo or 0.0, energy or 0.0, danceability or 0.0, loudness or 0.0]
    key_oh = [1.0 if key == k else 0.0 for k in KEYS]
    mode_oh = [1.0 if mode == m else 0.0 for m in MODES]
    return base + key_oh + mode_oh


def train_projection(conn):
    from sklearn.linear_model import Ridge
    from sklearn.preprocessing import StandardScaler

    log("[projection] читаем обогащённые треки с ALS-факторами...")
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT f.canonical_id, f.tempo, f.energy, f.danceability, f.valence,
                   f.key, f.mode, l.factor
            FROM track_features f
            JOIN item_factors_lfm l ON l.canonical_id = f.canonical_id
            WHERE f.enrichment_status = 'done'
            """
        )
        rows = cur.fetchall()

    if len(rows) < 2:
        log(f"[projection] мало данных для обучения ({len(rows)}) — пропуск")
        return False

    ids = [r[0] for r in rows]
    X = np.array([feature_vector(r[1:7]) for r in rows], dtype=np.float64)
    V = np.array([[float(x) for x in str(r[7]).strip("[]").split(",")] for r in rows])

    scaler = StandardScaler().fit(X)
    Xs = scaler.transform(X)
    W = Ridge(alpha=RIDGE_LAMBDA).fit(Xs, V)
    log(f"[projection] ridge обучен на {len(rows)} треках, R^2={W.score(Xs, V):.3f}")

    # Проецируем ВСЕ обогащённые треки.
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT canonical_id, tempo, energy, danceability, valence, key, mode
            FROM track_features WHERE enrichment_status = 'done'
            """
        )
        all_rows = cur.fetchall()
        X_all = scaler.transform(
            np.array([feature_vector(r[1:7]) for r in all_rows], dtype=np.float64)
        )
        P = W.predict(X_all)
        cur.execute("TRUNCATE item_factors_proj")
        for r, p in zip(all_rows, P):
            cur.execute(
                "INSERT INTO item_factors_proj (canonical_id, factor) VALUES (%s, %s::vector)",
                (r[0], vec_literal(p)),
            )
    log(f"[projection] item_factors_proj: {len(all_rows)} треков")
    return True


# --- Сервинг top-N ---

def parse_factor(s):
    """pgvector-строка '[1,2,...]' -> numpy-вектор."""
    return np.array([float(x) for x in str(s).strip("[]").split(",")])


def cosine_sim(a, b):
    na = np.linalg.norm(a)
    nb = np.linalg.norm(b)
    if na == 0 or nb == 0:
        return 0.0
    return float(a @ b / (na * nb))


def serve_topn(conn):
    with conn.cursor() as cur:
        cur.execute("SELECT DISTINCT user_id FROM interactions WHERE weight > 0")
        users = [r[0] for r in cur.fetchall()]
    log(f"[topn] пользователей для пересчёта: {len(users)}")

    for uid in users:
        with conn.cursor() as cur:
            cur.execute("SELECT factor FROM user_factors WHERE user_id = %s", (uid,))
            row = cur.fetchone()
            if row:
                u = str(row[0])
            else:
                # Cold start: среднее ALS-факторов понравившихся треков.
                cur.execute(
                    """
                    SELECT l.factor FROM interactions i
                    JOIN item_factors_lfm l ON l.canonical_id = i.canonical_id
                    WHERE i.user_id = %s AND i.weight > 0
                    """,
                    (uid,),
                )
                factors = [parse_factor(r[0]) for r in cur.fetchall()]
                if not factors:
                    continue
                u = vec_literal(np.mean(factors, axis=0))

            # Лайки пользователя — для обоснований («похоже на …»).
            cur.execute(
                """
                SELECT l.factor, c.card->>'title', c.card->>'artist'
                FROM interactions i
                JOIN item_factors_lfm l ON l.canonical_id = i.canonical_id
                JOIN canonical_tracks c ON c.canonical_id = i.canonical_id
                WHERE i.user_id = %s AND i.weight > 0
                ORDER BY i.weight DESC, i.ts DESC LIMIT 10
                """,
                (uid,),
            )
            likes = [(parse_factor(r[0]), r[1], r[2]) for r in cur.fetchall()]

            # Пул — только реальные ALS-факторы с поддержкой >= 5 слушателей
            # (отсев вырожденных). Берём с запасом, чтобы хватило после
            # дедупликации по исполнителям.
            cur.execute(
                """
                SELECT l.canonical_id, l.factor, a.primary_name,
                       1 - (l.factor <=> %s::vector) AS score
                FROM item_factors_lfm l
                JOIN canonical_tracks c ON c.canonical_id = l.canonical_id
                JOIN artists_canon a ON a.artist_id = c.artist_id
                WHERE l.supported
                  AND l.canonical_id NOT IN (
                  SELECT canonical_id FROM interactions WHERE user_id = %s
                )
                ORDER BY l.factor <=> %s::vector
                LIMIT %s
                """,
                (u, uid, u, TOP_N * 10),
            )
            candidates = cur.fetchall()

            # Не больше 2 треков на исполнителя (как в онлайн-встряхивании).
            picked = []
            artist_count = {}
            for cid, factor, artist, score in candidates:
                key = (artist or "").lower()
                if artist_count.get(key, 0) >= 2:
                    continue
                artist_count[key] = artist_count.get(key, 0) + 1
                picked.append((cid, factor, score))
                if len(picked) >= TOP_N:
                    break

            # Своп выдачи в транзакции: читатели видят либо старый набор,
            # либо новый — никогда пустоту между DELETE и INSERT.
            with conn.transaction(), conn.cursor() as cur:
                cur.execute("DELETE FROM recommendations WHERE user_id = %s", (uid,))
                for cid, factor, score in picked:
                    # Обоснование: ближайший по косинусу лайк пользователя.
                    reason = None
                    if likes:
                        v = parse_factor(factor)
                        best = max(likes, key=lambda lk: cosine_sim(v, lk[0]))
                        reason = json.dumps(
                            {"title": best[1], "artist": best[2]},
                            ensure_ascii=False,
                        )
                    cur.execute(
                        """
                        INSERT INTO recommendations (user_id, canonical_id, score, reason)
                        VALUES (%s, %s, %s, %s)
                        """,
                        (uid, cid, score, reason),
                    )
        log(f"[topn] user {uid}: top-{TOP_N} записан")


def main():
    cmd = sys.argv[1] if len(sys.argv) > 1 else "all"
    t0 = time.time()
    with psycopg.connect(DB_URL, autocommit=True) as conn:
        if cmd in ("als", "all"):
            train_als(conn)
        if cmd in ("projection", "all"):
            train_projection(conn)
        if cmd in ("topn", "all"):
            serve_topn(conn)
    log(f"[train] всё завершено за {(time.time() - t0) / 60:.1f} мин")


if __name__ == "__main__":
    main()
