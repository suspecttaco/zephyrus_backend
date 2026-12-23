#!/bin/sh
# Respaldo periodico de PostgreSQL (pg_dump -Fc) con retencion por conteo.
# Uso: pg-backup.sh loop | once | prune | verify <archivo> | health | restore <archivo> <base>
set -eu
umask 077

BACKUP_DIR="${BACKUP_DIR:-/backups}"
BACKUP_INTERVAL_SECONDS="${BACKUP_INTERVAL_SECONDS-86400}"
BACKUP_RETENTION_COUNT="${BACKUP_RETENTION_COUNT-7}"
BACKUP_ON_START="${BACKUP_ON_START-1}"
BACKUP_ALLOW_OVERWRITE="${BACKUP_ALLOW_OVERWRITE-0}"
NAME_PATTERN='^zephyrus-[0-9]{8}T[0-9]{6}Z\.dump$'

log() {
    printf '%s\n' "$*"
}

die() {
    code=$1
    shift
    log "$*" >&2
    exit "$code"
}

# Sin ceros a la izquierda: dentro de $(( )) un "007" se leeria como octal.
require_int() {
    name=$1
    value=$2
    min=$3
    max=$4
    case $value in
        '' | 0* | *[!0-9]*) die 2 "invalid $name: expected an integer between $min and $max" ;;
    esac
    if [ "$value" -lt "$min" ] || [ "$value" -gt "$max" ]; then
        die 2 "invalid $name: expected an integer between $min and $max"
    fi
}

require_flag() {
    case $2 in
        0 | 1) ;;
        *) die 2 "invalid $1: expected 0 or 1" ;;
    esac
}

validate_env() {
    require_int BACKUP_INTERVAL_SECONDS "$BACKUP_INTERVAL_SECONDS" 60 604800
    require_int BACKUP_RETENTION_COUNT "$BACKUP_RETENTION_COUNT" 1 365
    require_flag BACKUP_ON_START "$BACKUP_ON_START"
    require_flag BACKUP_ALLOW_OVERWRITE "$BACKUP_ALLOW_OVERWRITE"
    case $BACKUP_DIR in
        /* | ./* | ../*) ;;
        *) die 2 "invalid BACKUP_DIR: expected a path" ;;
    esac
}

require_database() {
    [ -n "${PGDATABASE:-}" ] || die 2 "PGDATABASE is required"
}

list_backups() {
    ls -1 "$BACKUP_DIR" 2>/dev/null | grep -E "$NAME_PATTERN" | sort || true
}

mtime() {
    stat -c %Y "$1" 2>/dev/null || stat -f %m "$1"
}

cmd_prune() {
    removed=0
    for name in $(list_backups | sort -r | tail -n +"$((BACKUP_RETENTION_COUNT + 1))"); do
        rm -f -- "$BACKUP_DIR/$name"
        removed=$((removed + 1))
    done
    log "prune removed $removed"
    # Un SIGKILL durante pg_dump deja un temporal que ningun trap limpia; el margen de un dia evita tocar uno en curso.
    find "$BACKUP_DIR" -maxdepth 1 -name '.zephyrus-*.tmp*' -mmin +1440 -exec rm -f -- {} + 2>/dev/null || true
}

cmd_verify() {
    file=${1:-}
    [ -n "$file" ] || die 2 "usage: verify <file>"
    [ -f "$file" ] && [ -r "$file" ] || die 4 "backup file not found or unreadable: $file"
    pg_restore --list "$file" >/dev/null 2>&1 || die 4 "backup file is not a readable pg_dump archive: $file"
}

TMP_FILE=""
cleanup_tmp() {
    if [ -n "$TMP_FILE" ]; then
        rm -f -- "$TMP_FILE"
    fi
}

cmd_once() {
    require_database
    mkdir -p "$BACKUP_DIR"
    chmod 700 "$BACKUP_DIR"
    sello=$(date -u +%Y%m%dT%H%M%SZ)
    final="$BACKUP_DIR/zephyrus-$sello.dump"
    TMP_FILE="$BACKUP_DIR/.zephyrus-$sello.tmp"
    trap cleanup_tmp EXIT

    if [ -e "$final" ]; then
        log "backup failed: $final already exists"
        return 1
    fi
    if ! pg_dump -Fc --no-owner --no-privileges -f "$TMP_FILE" 2>"$TMP_FILE.err"; then
        log "backup failed: pg_dump: $(head -n 1 "$TMP_FILE.err")"
        rm -f -- "$TMP_FILE.err"
        return 1
    fi
    rm -f -- "$TMP_FILE.err"
    if ! pg_restore --list "$TMP_FILE" >/dev/null 2>&1; then
        log "backup failed: the new dump is not readable by pg_restore"
        return 1
    fi
    # El llamador de loop corre cmd_once bajo "|| true", lo que desactiva set -e: sin este chequeo un mv fallido pasaria por exito.
    if ! mv -- "$TMP_FILE" "$final"; then
        log "backup failed: could not move the dump into place"
        return 1
    fi
    TMP_FILE=""
    log "backup ok $final $(wc -c <"$final" | tr -d ' ')"
    cmd_prune
}

cmd_health() {
    newest=$(list_backups | tail -n 1)
    now=$(date +%s)
    limit=$((BACKUP_INTERVAL_SECONDS * 2))
    if [ -n "$newest" ]; then
        file="$BACKUP_DIR/$newest"
        [ -s "$file" ] || die 1 "unhealthy: $newest is empty"
        age=$((now - $(mtime "$file")))
        [ "$age" -lt "$limit" ] || die 1 "unhealthy: newest backup is stale (${age}s, limit ${limit}s)"
        return 0
    fi
    # Sin respaldos aun: con BACKUP_ON_START=0 el primero llega tras un intervalo.
    if [ -f "$BACKUP_DIR/.started" ]; then
        age=$((now - $(mtime "$BACKUP_DIR/.started")))
        [ "$age" -lt "$BACKUP_INTERVAL_SECONDS" ] && return 0
    fi
    die 1 "unhealthy: no backups yet"
}

stop_loop() {
    # $! ya apunta al sleep aunque la senal llegue antes del wait. SIGKILL porque un hijo recien creado aun puede tener el
    # trap del padre y tragarse un SIGTERM antes de ejecutar sleep (pasa con el ash de la imagen de produccion).
    pid=${!:-}
    [ -z "$pid" ] || kill -KILL "$pid" 2>/dev/null || true
    log "backup loop stopped"
    exit 0
}

cmd_loop() {
    require_database
    mkdir -p "$BACKUP_DIR"
    chmod 700 "$BACKUP_DIR"
    : >"$BACKUP_DIR/.started"
    trap stop_loop TERM INT
    log "backup loop started interval=${BACKUP_INTERVAL_SECONDS}s retention=$BACKUP_RETENTION_COUNT"
    if [ "$BACKUP_ON_START" = 1 ]; then
        (cmd_once) || true
    fi
    while :; do
        sleep "$BACKUP_INTERVAL_SECONDS" &
        wait "$!" || true
        (cmd_once) || true
    done
}

user_tables() {
    psql -d "$1" -Atq -v ON_ERROR_STOP=1 -c \
        "SELECT count(*) FROM pg_tables WHERE schemaname NOT IN ('pg_catalog', 'information_schema')"
}

# Un pg_restore mas nuevo que el servidor emite SET transaction_timeout, que PostgreSQL 16 rechaza. Se reintenta pasando
# por SQL sin esa linea; sigue siendo todo-o-nada porque psql corre en una sola transaccion con ON_ERROR_STOP.
apply_archive() {
    err=$(mktemp)
    if pg_restore --no-owner --exit-on-error --single-transaction -d "$2" "$1" 2>"$err"; then
        rm -f -- "$err"
        return 0
    fi
    if ! grep -q transaction_timeout "$err"; then
        rm -f -- "$err"
        return 1
    fi
    rm -f -- "$err"
    work=$(mktemp -d)
    trap 'rm -rf -- "$work"' EXIT
    pg_restore --no-owner -f "$work/full.sql" "$1" 2>/dev/null || return 1
    sed '/^SET transaction_timeout/d' "$work/full.sql" >"$work/compat.sql"
    psql -q -d "$2" -v ON_ERROR_STOP=1 --single-transaction -f "$work/compat.sql" >/dev/null 2>&1
}

cmd_restore() {
    file=${1:-}
    base=${2:-}
    [ $# -eq 2 ] || die 2 "usage: restore <file> <database>"
    printf '%s' "$base" | grep -Eq '^[a-z_][a-z0-9_]*$' || die 2 "invalid database name: expected ^[a-z_][a-z0-9_]*\$"
    require_database
    if [ "$base" = "$PGDATABASE" ] && [ "$BACKUP_ALLOW_OVERWRITE" != 1 ]; then
        die 3 "refusing to restore over the live database $base (set BACKUP_ALLOW_OVERWRITE=1 to allow it on an empty one)"
    fi
    cmd_verify "$file"

    created=0
    exists=$(psql -d postgres -Atq -v ON_ERROR_STOP=1 -c "SELECT 1 FROM pg_database WHERE datname = '$base'") ||
        die 1 "restore failed: cannot query the server"
    if [ -z "$exists" ]; then
        createdb "$base" || die 1 "restore failed: cannot create database $base"
        created=1
    fi

    discard_created() {
        [ "$created" = 0 ] || dropdb --if-exists "$base" >/dev/null 2>&1 || true
    }

    existing=$(user_tables "$base") || {
        discard_created
        die 1 "restore failed: cannot inspect database $base"
    }
    if [ "$existing" != 0 ]; then
        die 3 "refusing to restore into $base: it already has $existing tables"
    fi

    if ! apply_archive "$file" "$base"; then
        discard_created
        die 1 "restore failed: pg_restore reported errors; nothing was applied"
    fi

    expected=$(pg_restore --list "$file" | grep -Ec '^[0-9]+; [0-9]+ [0-9]+ TABLE [a-z_]+ ' || true)
    restored=$(user_tables "$base") || restored=-1
    if [ "$expected" != "$restored" ]; then
        discard_created
        die 1 "restore failed: expected $expected tables, found $restored"
    fi
    log "restore ok $file $base $restored tables"
}

validate_env
command=${1:-}
[ $# -eq 0 ] || shift
case $command in
    loop) cmd_loop ;;
    once) cmd_once ;;
    prune) cmd_prune ;;
    verify) cmd_verify "$@" ;;
    health) cmd_health ;;
    restore) cmd_restore "$@" ;;
    *) die 2 "usage: pg-backup.sh loop|once|prune|verify <file>|health|restore <file> <database>" ;;
esac
