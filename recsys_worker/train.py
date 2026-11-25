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

    with conn.cursor() as cur:
        cur.execute("TRUNCATE item_factors_lfm")
        batch = []
        for cid, i in item_idx.items():
            batch.append((cid, vec_literal(model.item_factors[i])))
            if len(batch) >= 5000:
                cur.executemany(
                    "INSERT INTO item_factors_lfm (canonical_id, factor) VALUES (%s, %s::vector)",
                    batch,
                )
                batch.clear()
        if batch:
            cur.executemany(
                "INSERT INTO item_factors_lfm (canonical_id, factor) VALUES (%s, %s::vector)",
                batch,
            )
        log(f"[als] item_factors_lfm: {len(item_idx)} записей")
        cur.execute("TRUNCATE user_factors")
        for uid, i in own_user_idx.items():
            cur.execute(
                """INSERT INTO user_factors (user_id, factor) VALUES (%s, %s::vector)
                   ON CONFLICT (user_id) DO UPDATE SET factor = EXCLUDED.factor""",
                (uid, vec_literal(model.user_factors[i])),
            )
    log("[als] факторы записаны")

    # Поддержка треков (число слушателей) — фильтр вырожденных факторов.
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
        cur.execute("SELECT count(*) FROM item_support WHERE listeners >= 5")
        log(f"[als] item_support обновлён, треков с >=5 слушателями: {cur.fetchone()[0]}")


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
                # Cold start: среднее проекций понравившихся (спека §6).
                cur.execute(
                    """
                    SELECT p.factor FROM interactions i
                    JOIN item_factors_proj p ON p.canonical_id = i.canonical_id
                    WHERE i.user_id = %s AND i.weight > 0
                    """,
                    (uid,),
                )
                factors = [
                    np.array([float(x) for x in str(r[0]).strip("[]").split(",")])
                    for r in cur.fetchall()
                ]
                if not factors:
                    continue
                u = vec_literal(np.mean(factors, axis=0))

            cur.execute("DELETE FROM recommendations WHERE user_id = %s", (uid,))
            cur.execute(
                """
                INSERT INTO recommendations (user_id, canonical_id, score)
                SELECT %s, p.canonical_id, 1 - (p.factor <=> %s::vector)
                FROM item_factors_proj p
                WHERE p.canonical_id NOT IN (
                  SELECT canonical_id FROM interactions WHERE user_id = %s
                )
                ORDER BY p.factor <=> %s::vector
                LIMIT %s
                """,
                (uid, u, uid, u, TOP_N),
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
