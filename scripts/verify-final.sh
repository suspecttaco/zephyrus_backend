#!/usr/bin/env bash
set -euo pipefail

# Verificación de cierre: en serie, se detiene en el primer fallo y sale con 0 solo si todo pasa.
cd "$(dirname "$0")/.."

reachable() {
  (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null
}

if ! reachable "${POSTGRES_PORT:-5432}"; then
  echo "verify:final necesita PostgreSQL en el puerto ${POSTGRES_PORT:-5432}: ejecuta 'npm run db:up'" >&2
  exit 1
fi
if ! reachable "${REDIS_PORT:-6379}"; then
  echo "verify:final necesita Redis en el puerto ${REDIS_PORT:-6379}: ejecuta 'npm run redis:up'" >&2
  exit 1
fi

step() {
  echo
  echo "==> $*"
}

SERVER_PID=""
cleanup() {
  if [ -n "$SERVER_PID" ]; then
    if kill -0 "$SERVER_PID" 2>/dev/null; then
      kill "$SERVER_PID"
    fi
    # wait devuelve el código de la señal (143): es la parada esperada, no un fallo.
    wait "$SERVER_PID" 2>/dev/null || stopped=$?
  fi
}
trap cleanup EXIT

step "init.sh con integración y servicios obligatorios"
RUN_INTEGRATION=1 REQUIRE_SERVICES=1 ./init.sh

step "format:check"
npm run format:check

step "test:coverage (umbral 80)"
npm run test:coverage

step "smoke oficial contra dist/server.js en memoria"
SMOKE_PORT="$(node -e 'const s=require("net").createServer();s.listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})')"
SMOKE_LOG="$(mktemp)"
PORT="$SMOKE_PORT" PERSISTENCE_DRIVER=memory \
  JWT_SECRET="${JWT_SECRET:-$(node -e 'console.log(require("crypto").randomBytes(32).toString("hex"))')}" \
  node dist/server.js >"$SMOKE_LOG" 2>&1 &
SERVER_PID=$!
for _ in $(seq 1 200); do
  if grep -q "server_started" "$SMOKE_LOG"; then break; fi
  if ! kill -0 "$SERVER_PID" 2>/dev/null; then
    cat "$SMOKE_LOG" >&2
    echo "el servidor construido terminó antes de escuchar" >&2
    exit 1
  fi
  sleep 0.1
done
grep -q "server_started" "$SMOKE_LOG" || { cat "$SMOKE_LOG" >&2; echo "el servidor construido no escuchó a tiempo" >&2; exit 1; }
PORT="$SMOKE_PORT" HOST=127.0.0.1 node scripts/official/smoke_test.js --deliverable=e4.2
PORT="$SMOKE_PORT" HOST=127.0.0.1 node scripts/official/smoke_test.js --deliverable=all
cleanup
SERVER_PID=""
rm -f "$SMOKE_LOG"

step "docker compose config"
# La validación no necesita el secreto real: Compose exige DB_PASSWORD aunque solo se valide el archivo.
DB_PASSWORD="${DB_PASSWORD:-verify-final-config-check}" docker compose -f docker-compose.yml config -q

echo
echo "verify:final OK"
