# PostgreSQL 16 (alpine) + pgvector, собранный из исходников.
# Пакет postgresql-pgvector из apk ставится в каталоги системного postgres
# (Alpine), а не в /usr/local образа postgres:16-alpine — поэтому собираем.
# Alpine оставлен ради совместимости с существующим volume pgdata (musl).

FROM postgres:16-alpine AS pgvector-build
RUN apk add --no-cache git make gcc musl-dev
# with_llvm=no: postgres в образе собран с clang-21, которого нет в apk —
# биткод для JIT-inlining не собрать, на работу расширения это не влияет.
RUN git clone --branch v0.8.1 --depth 1 https://github.com/pgvector/pgvector.git /tmp/pgvector \
 && cd /tmp/pgvector && make with_llvm=no && make with_llvm=no install

FROM postgres:16-alpine
COPY --from=pgvector-build /usr/local/lib/postgresql/vector.so \
     /usr/local/lib/postgresql/vector.so
COPY --from=pgvector-build /usr/local/share/postgresql/extension/vector* \
     /usr/local/share/postgresql/extension/
