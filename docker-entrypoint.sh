#!/bin/sh
set -eu

if [ "${RUN_MIGRATIONS:-1}" = "1" ]; then
  node dist/infrastructure/postgres/cli/db.js migrate
fi

exec "$@"
