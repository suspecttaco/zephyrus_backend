# Sistema de Gestión de Finanzas Personales y Compartidas para Familias y Compañeros de Vivienda

[![CI](https://github.com/DesarrolloBackend-2026-402/23122722/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/DesarrolloBackend-2026-402/23122722/actions/workflows/ci.yml)

Backend for personal and shared finances aimed at families and roommates: tracks credit/debit
card and cash expenses, installment purchases, debts between people, and card cut-off date
reminders — replacing the manual spreadsheet.

Guía de operación, en orden de lectura: [instalar, levantar, operar y verificar](docs/operacion.md).

## Ejecutar el servidor

Requisitos: Node.js 26 (la versión del `Dockerfile` y de CI) y npm.

```bash
npm ci
cp .env.example .env
npm run dev
```

Comprueba que responde:

```bash
curl http://localhost:3000/api/v1/health
# {"status":"ok","timestamp":"2026-11-05T12:00:00.000Z","services":{...},"queue":{...},"compute":{...}}
```

`PORT` vacío o ausente equivale a `3000`; un valor que no sea un entero de 0 a 65535 aborta el arranque con código 1.

## Variables de entorno

Todas se leen del entorno del proceso (`npm run dev` carga `.env`). Los valores inválidos abortan el arranque con código 1, nombran la variable y nunca muestran su valor.

| Variable                                                               | Defecto                                 | Descripción                                                                                                                      |
| ---------------------------------------------------------------------- | --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `PORT`                                                                 | `3000`                                  | Puerto HTTP (0 a 65535; 0 elige uno libre)                                                                                       |
| `NODE_ENV`                                                             | vacío                                   | `production` exige `JWT_SECRET` propio de 32 bytes o más y bloquea `seed` y `rollback`                                           |
| `CORS_ORIGIN`                                                          | `http://localhost:3000`                 | Único origen permitido por CORS                                                                                                  |
| `PERSISTENCE_DRIVER`                                                   | `memory`                                | `memory` o `postgres`                                                                                                            |
| `DATABASE_URL`                                                         | ninguno                                 | URL `postgres://` (obligatoria con `postgres` y para los comandos `db:*`)                                                        |
| `DATABASE_POOL_MAX`, `DATABASE_CONNECT_TIMEOUT_MS`                     | `10`, `5000`                            | Tamaño del pool y espera de conexión                                                                                             |
| `METRICS_TOKEN`                                                        | ninguno                                 | Habilita `GET /api/v1/metricas/rendimiento` (16 caracteres o más); sin ella la ruta responde `404`                               |
| `TEST_DATABASE_URL`                                                    | ninguno                                 | Base de las pruebas de integración                                                                                               |
| `JWT_SECRET`                                                           | ninguno                                 | Secreto de firma de tokens; obligatorio con `NODE_ENV=production` (ver «Tokens de acceso»)                                       |
| `JWT_SECRET_PREVIOUS`, `JWT_EXPIRES_IN`, `JWT_CLOCK_TOLERANCE_SECONDS` | ver sección JWT                         | Rotación, vida del token y tolerancia de reloj                                                                                   |
| `PASSWORD_HASH_COST`                                                   | `12`                                    | Costo de bcrypt (12 a 15)                                                                                                        |
| `LOGIN_RATE_LIMIT_MAX`, `LOGIN_RATE_LIMIT_IP_MAX`                      | `5`, `20`                               | Fallos de login por (correo, IP) y por IP en la ventana (ver «Protección contra fuerza bruta»)                                   |
| `AUDIT_SUBJECT_KEY`                                                    | derivada del secreto de firma           | Clave del HMAC que pseudonimiza el correo en la bitácora (16 caracteres o más; ver «Intentos de seguridad»)                      |
| `LOGIN_RATE_LIMIT_WINDOW_SECONDS`                                      | `900`                                   | Ventana del límite de intentos fallidos (10 a 86400)                                                                             |
| `REFRESH_TOKEN_IDLE_TTL`, `REFRESH_TOKEN_ABSOLUTE_TTL`                 | `7d`, `30d`                             | Inactividad máxima (deslizante, `1h` a `90d`) y vida absoluta (hasta `365d`) de la sesión renovable (ver «Sesión renovable»)     |
| `REFRESH_REUSE_GRACE_SECONDS`, `REFRESH_MAX_SESSIONS_PER_USER`         | `10`, `10`                              | Ventana de gracia ante carreras (0 a 60) y sesiones simultáneas por usuario (1 a 50)                                             |
| `REFRESH_RATE_LIMIT_MAX`, `REFRESH_RATE_LIMIT_WINDOW_SECONDS`          | `30`, `900`                             | Renovaciones rechazadas por IP y ventana (1 a 1000 y 10 a 86400)                                                                 |
| `REFRESH_COOKIE_SECURE`, `CORS_ALLOW_CREDENTIALS`                      | `true` en producción, `false`           | Atributo `Secure` de la cookie `zx_refresh` y `Access-Control-Allow-Credentials` solo para el origen exacto de `CORS_ORIGIN`     |
| `HTTP_BODY_LIMIT_BYTES`                                                | `102400`                                | Tamaño máximo del cuerpo JSON en bytes (1024 a 10485760; ver «Endurecimiento HTTP y freno de login»)                             |
| `LOG_LEVEL`                                                            | `info`                                  | Nivel mínimo de los logs JSON: `debug`, `info`, `warn`, `error` o `silent` (ver «Registro estructurado»)                         |
| `SEED_DEMO_PASSWORD`                                                   | ninguno                                 | Contraseña del usuario demo y del administrador de desarrollo; obligatoria para `npm run db:seed`                                |
| `REDIS_URL`                                                            | ausente                                 | URL `redis://` o `rediss://` (índice 0 a 15); sin ella no se crea cliente y `redis` queda `disabled`                             |
| `REDIS_CONNECT_TIMEOUT_MS`, `REDIS_COMMAND_TIMEOUT_MS`                 | `1000`, `300`                           | Espera de conexión (100 a 10000) y de cada comando (50 a 5000)                                                                   |
| `QUEUE_DRIVER`                                                         | `redis` con `REDIS_URL`, si no `memory` | `redis` (BullMQ) o `memory` (doble no persistente); `redis` sin `REDIS_URL` aborta (ver «Cola de trabajos»)                      |
| `QUEUE_NAME`, `QUEUE_PREFIX`                                           | `jobs`, `sgfpc`                         | Nombre de la cola (`[a-z0-9-]`, 1 a 40) y prefijo de las claves de Redis                                                         |
| `QUEUE_MAX_ATTEMPTS`                                                   | `5`                                     | Intentos totales por trabajo, incluido el primero (1 a 20)                                                                       |
| `QUEUE_BACKOFF_BASE_MS`, `QUEUE_BACKOFF_MAX_MS`                        | `1000`, `60000`                         | Base (10 a 600000) y tope de la espera exponencial entre intentos; el tope no puede ser menor que la base                        |
| `QUEUE_CONCURRENCY`                                                    | `5`                                     | Trabajos simultáneos por worker (1 a 100)                                                                                        |
| `QUEUE_LOCK_DURATION_MS`                                               | `30000`                                 | Bloqueo de un trabajo activo (5000 a 600000); vencido sin renovarse, el trabajo se reasigna                                      |
| `QUEUE_ENQUEUE_TIMEOUT_MS`                                             | `500`                                   | Plazo de `enqueue` y de las consultas de la cola (50 a 5000)                                                                     |
| `QUEUE_MAX_PAYLOAD_BYTES`                                              | `65536`                                 | Tamaño máximo del JSON de un trabajo (1024 a 1048576)                                                                            |
| `QUEUE_SHUTDOWN_TIMEOUT_MS`                                            | `8000`                                  | Espera máxima a los trabajos activos al cerrar (500 a 60000)                                                                     |
| `QUEUE_FAILED_RETENTION_SECONDS`                                       | `604800`                                | Cuánto conserva Redis el trabajo fallido original (60 a 31536000); la DLQ no expira                                              |
| `QUEUE_EMBEDDED_WORKER`                                                | `1`                                     | `1` arranca un worker dentro del servidor; `0` lo desactiva (Compose lo usa en `app`)                                            |
| `COMPUTE_DRIVER`                                                       | `workerpool`                            | `workerpool` (hilos) o `inline` (hilo principal, para pruebas; ver «Cómputo en hilos»)                                           |
| `COMPUTE_MIN_WORKERS`, `COMPUTE_MAX_WORKERS`                           | `0`, `2`                                | Hilos mínimos (0 a 16) y máximos (1 a 32); el mínimo no puede superar al máximo                                                  |
| `COMPUTE_QUEUE_MAX`                                                    | `100`                                   | Tareas en espera además de las activas (0 a 1000); pasado el tope se rechazan al instante                                        |
| `COMPUTE_TASK_TIMEOUT_MS`                                              | `30000`                                 | Tiempo límite por tarea (100 a 600000); al vencer se termina el hilo                                                             |
| `COMPUTE_SHUTDOWN_TIMEOUT_MS`                                          | `5000`                                  | Espera máxima a las tareas activas al cerrar (500 a 60000); luego se fuerza                                                      |
| `NOTIFICATIONS_RECONCILE_INTERVAL_MS`                                  | `60000`                                 | Cada cuánto el worker barre el historial buscando avisos sin entregar (1000 a 3600000; ver «Notificaciones»)                     |
| `NOTIFICATIONS_RECONCILE_GRACE_SECONDS`                                | `30`                                    | Antigüedad mínima de una entrada antes de reencolarla (5 a 3600); debe ser menor que la ventana                                  |
| `NOTIFICATIONS_RECONCILE_WINDOW_HOURS`                                 | `24`                                    | Hasta cuántas horas atrás se recuperan avisos perdidos (1 a 720)                                                                 |
| `NOTIFICATIONS_RECONCILE_BATCH`                                        | `200`                                   | Máximo de entradas que reencola cada barrido (1 a 1000)                                                                          |
| `NOTIFICATIONS_CUTOFF_LEAD_DAYS`                                       | `3`                                     | Días de anticipación al corte de una tarjeta desde los que se avisa (1 a 30; ver «Cortes de tarjeta»)                            |
| `NOTIFICATIONS_CUTOFF_SCAN_INTERVAL_MS`                                | `3600000`                               | Cada cuánto el worker barre las tarjetas con corte (1000 a 86400000)                                                             |
| `NOTIFICATIONS_CUTOFF_SCAN_BATCH`                                      | `200`                                   | Tarjetas que lee cada lote del barrido (1 a 1000)                                                                                |
| `INSTALLMENTS_CHARGE_SCAN_INTERVAL_MS`                                 | `3600000`                               | Cada cuánto el worker barre las mensualidades vencidas (1000 a 86400000)                                                         |
| `INSTALLMENTS_CHARGE_SCAN_BATCH`                                       | `200`                                   | Compras que lee cada lote del barrido de cargos (1 a 1000)                                                                       |
| `PROJECTION_CATCHUP_INTERVAL_MS`                                       | `30000`                                 | Temporizador que pone al día la proyección del resumen del hogar (1000 a 3600000; ver «Proyección CQRS»)                         |
| `PROJECTION_BATCH_SIZE`                                                | `200`                                   | Eventos por lote de la proyección, una transacción cada uno (1 a 1000)                                                           |
| `WS_ENABLED`                                                           | `true`                                  | `false` apaga el canal WebSocket: un `Upgrade` recibe `404` (ver «Tiempo real (WebSockets)»)                                     |
| `WS_HEARTBEAT_INTERVAL_MS`                                             | `30000`                                 | Cada cuánto el servidor envía `ping` (1000 a 600000); la conexión que no responde `pong` se termina                              |
| `WS_MAX_CONNECTIONS_PER_USER`                                          | `5`                                     | Conexiones abiertas por usuario (1 a 100); el siguiente handshake recibe `429`                                                   |
| `WS_MAX_BUFFERED_BYTES`                                                | `1048576`                               | Envío pendiente máximo por conexión (1024 a 67108864); al superarlo se cierra con `1013`                                         |
| `WS_ALLOWED_ORIGINS`                                                   | vacío                                   | Orígenes permitidos separados por coma (`https://app.example.com`); vacío no valida `Origin`                                     |
| `CACHE_ENABLED`                                                        | `true`                                  | `false` desactiva por completo la caché de lectura (ver «Caché de lectura»)                                                      |
| `CACHE_TTL_CATALOG_SECONDS`, `CACHE_TTL_LIST_SECONDS`                  | `300`, `60`                             | TTL del catálogo de categorías (1 a 86400) y de los listados de gastos y liquidaciones (1 a 3600)                                |
| `CACHE_MEMORY_TTL_SECONDS`, `CACHE_LRU_MAX_ENTRIES`                    | `30`, `500`                             | TTL (1 a 3600) y tamaño máximo (10 a 100000) del respaldo LRU en memoria                                                         |
| `CACHE_MAX_ENTRY_BYTES`                                                | `262144`                                | Tamaño máximo de una entrada cacheable (1024 a 4194304); las mayores no se almacenan                                             |
| `CACHE_DEBUG_HEADER`                                                   | `false`                                 | `true` añade `X-Cache: HIT\|MISS\|BYPASS` a los listados cacheados                                                               |
| `TRUST_PROXY`                                                          | vacío (apagado)                         | Saltos de confianza (1 a 10) o lista `loopback`, `linklocal`, `uniquelocal`, IP o CIDR; inválido: código 2 (ver «Proxy inverso») |

## API de autenticación

Las rutas viven bajo `/api/v1` y devuelven JSON. Los errores usan siempre el mismo envelope `{ "error": { "code", "message", "details"? } }`.

| Método y ruta                            | Acceso    | Éxito                                                                             | Errores                                                                                                                                                                 |
| ---------------------------------------- | --------- | --------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /api/v1/auth/register`             | público   | `201 { user, accessToken, tokenType, expiresIn, refreshToken, refreshExpiresIn }` | `400` cuerpo inválido, `409` correo ya registrado                                                                                                                       |
| `POST /api/v1/auth/login`                | público   | `200 { user, accessToken, tokenType, expiresIn, refreshToken, refreshExpiresIn }` | `400` cuerpo inválido, `401` credenciales erróneas (mismo cuerpo siempre), `429` demasiados intentos fallidos                                                           |
| `GET /api/v1/auth/me`                    | protegido | `200 { id, email, name, role, createdAt }`                                        | `401` token ausente, manipulado, expirado, revocado o de usuario eliminado                                                                                              |
| `POST /api/v1/auth/logout`               | protegido | `204` sin cuerpo (idempotente)                                                    | `400` cuerpo o consulta con campos, `401` token ausente, inválido o de usuario eliminado, `405` otros métodos                                                           |
| `POST /api/v1/auth/refresh-token`        | público   | `200 { user, accessToken, tokenType, expiresIn, refreshToken, refreshExpiresIn }` | `400` forma inválida o sin token, `401` token desconocido, vencido, revocado o reutilizado, `409` carrera dentro de la gracia, `429` límite por IP, `405` otros métodos |
| `POST /api/v1/auth/refresh-token/revoke` | público   | `204` sin cuerpo (idempotente)                                                    | `400` forma inválida, `405` otros métodos                                                                                                                               |
| `GET /api/v1/health`                     | público   | `200 { status: "ok", timestamp, services, queue, compute }`                       | —                                                                                                                                                                       |
| `GET /api/v1/items`                      | público   | `200 { data, page, limit, total, totalPages }`                                    | `400` query inválida, `405` otros métodos                                                                                                                               |

`register` recibe `{ email, password, name }` (contraseña de 8 a 72 bytes con letra y dígito, `name` de 1 a 100 caracteres) y rechaza cualquier campo desconocido, incluido `role`: todo usuario nuevo es `MEMBER` (Miembro / Roomie) y no hay forma de autoasignarse otro rol. `login` recibe `{ email, password }`. Las respuestas con token llevan `Cache-Control: no-store`. Un método no soportado responde `405` con `Allow`.

```bash
BASE=http://localhost:3000
curl -s -X POST $BASE/api/v1/auth/register -H 'content-type: application/json' \
  -d '{"email":"ana@example.com","password":"Clave1234","name":"Ana"}'
TOKEN=$(curl -s -X POST $BASE/api/v1/auth/login -H 'content-type: application/json' \
  -d '{"email":"ana@example.com","password":"Clave1234"}' | node -p "JSON.parse(require('fs').readFileSync(0,'utf8')).accessToken")
curl -s $BASE/api/v1/auth/me -H "Authorization: Bearer $TOKEN"
```

Con `PERSISTENCE_DRIVER=memory` los usuarios se crean solo con `register` y se pierden al reiniciar. En modo `cluster` con memoria cada _worker_ tiene su propio almacén, así que un usuario registrado en uno no existe en otro: usa `npm run dev` o `npm start` (un proceso) o PostgreSQL.

## Humo de tiempo real y carga

Todos los comandos se ejecutan con `sgfpc/` como directorio actual.

```bash
npm run dev                          # terminal 1 (driver memory, sin sembrar datos)
npm run smoke:realtime               # terminal 2: registro, WebSocket, eventos y aislamiento
```

`GET /api/v1/items` es el único listado público de solo lectura: devuelve el catálogo global de categorías de gasto con el mismo envelope `{ data, page, limit, total, totalPages }` y los mismos parámetros que `/categoriagastos` (`page`, `limit`, `q`, `sortBy`, `order`). No expone datos de usuarios. Solo acepta `GET` y `HEAD` (otros métodos dan `405` con `Allow: GET, HEAD`), no tiene detalle `/items/:id` y un parámetro inválido o desconocido da `400`. Todas las demás rutas de `/api/v1` siguen exigiendo token.

La carga con k6 vive en `scripts/k6_load_test.js` (k6 no se instala con npm). Se ejecuta desde `sgfpc/`, porque `handleSummary` escribe en `perf/reports/k6/`:

```bash
K6_SCENARIO=sustained npm run perf:k6   # equivale a k6 run scripts/k6_load_test.js con la versión anotada
K6_SCENARIO=sustained K6_EMAIL=ana@example.com K6_PASSWORD=Clave1234 TARGET_URL=http://localhost:3000 K6_REPORT_LABEL=prueba npm run perf:k6
```

- Perfil `sustained` (`ramping-vus`): 30 s hasta 100 VUs, meseta de 100 VUs durante `K6_SUSTAINED_DURATION` (por defecto `3m`) y bajada de 15 s; ninguna etapa supera 100 VUs. Cada iteración conserva `sleep(1)`.
- Umbrales oficiales: `http_req_duration` `p(95)<200` y `http_req_failed` `rate<0.01`; si alguno falla, k6 sale con código distinto de 0.
- `setup()` inicia sesión una sola vez con `K6_EMAIL` y `K6_PASSWORD` (por defecto `k6-load@zephyrus.test` y una contraseña de desarrollo); si el login da `401`, registra al usuario y reintenta una vez; un `429` aborta con un mensaje explícito. También obtiene el hogar (se crea uno si falta), el `id` del usuario y una categoría.
- Cada iteración envía `Authorization: Bearer <token>` y exige `200` exacto en `/health`, `/auth/me`, `/categoriagastos`, `/grupohogares` y `/gastos`; una de cada cinco iteraciones crea un gasto con `POST /gastos` y exige `201`. Las iteraciones no llaman a login ni a registro. El resumen cuenta las respuestas `429` y `401` (deben ser 0).
- Variables: `TARGET_URL` (por defecto `http://localhost:3000`), `K6_EMAIL`, `K6_PASSWORD`, `K6_SUSTAINED_DURATION`, `K6_REPORT_LABEL` (nombre de los archivos de reporte, por defecto el nombre del escenario), `K6_ENV_NOTE` y `K6_DATASET_NOTE` (texto libre que se copia al reporte, sin secretos). `npm run perf:k6` rellena la versión de k6.
- Al terminar, `handleSummary` escribe `perf/reports/k6/<K6_REPORT_LABEL>.json` y `.md` con solo métricas agregadas (sin token, correo ni identificadores). La carpeta debe existir.
- Con `PERSISTENCE_DRIVER=memory` el usuario se pierde al reiniciar el servidor; `setup()` lo vuelve a registrar.

Reproducir la corrida oficial (compose completo contra una base `*_perf` sembrada; las escrituras acumulan gastos, así que se vuelve a sembrar antes de cada corrida oficial):

```bash
export PERF_USER_PASSWORD=<clave>            # también se usa como K6_PASSWORD
npm run db:up && npm run perf:seed -- --profile standard
JWT_SECRET=<secreto> DB_NAME=backend_perf docker compose --env-file .env -f docker-compose.yml up -d --build --wait postgres redis app worker
K6_SCENARIO=sustained K6_EMAIL=perf-user-1@example.test K6_PASSWORD=$PERF_USER_PASSWORD K6_REPORT_LABEL=sustained npm run perf:k6
```

Corrida oficial (1 dic 2026, host de 16 CPU y 29 GiB, k6 v2.4.0 en el mismo host, dataset `standard`, sin optimizaciones necesarias; detalle en `perf/reports/k6/sustained.md`): 103 915 peticiones (458,74/s) y 19 975 iteraciones, 4 036 con escritura; `http_req_duration` p(95) 10,17 ms, p(99) 17,21 ms, máximo 609,76 ms; `http_req_failed` 0 (tasa 0); 243 736 checks aprobados y 0 fallidos; 0 respuestas `429` y 0 `401`; ambos umbrales aprobados.

### Pruebas de pico (k6) y métricas de rendimiento

El mismo `scripts/k6_load_test.js` trae el escenario `spike`: 250 VUs alcanzados en 5 s, meseta de 10 s y bajada de 5 s, solo con lecturas (`/health`, `/auth/me`, `/categoriagastos`, `/grupohogares`, `/gastos`). Un segundo escenario, `probe`, lee las métricas de la API una vez por segundo durante el pico y `teardown()` las lee otra vez 5 s después. Requiere `PERSISTENCE_DRIVER=postgres`: con memoria no hay pool y el script aborta con un mensaje claro.

```bash
export METRICS_TOKEN=$(openssl rand -hex 16)   # el mismo valor en la API y en k6
K6_SCENARIO=spike K6_EMAIL=perf-user-1@example.test K6_PASSWORD=$PERF_USER_PASSWORD K6_METRICS_TOKEN=$METRICS_TOKEN npm run perf:k6
K6_SCENARIO=spike K6_EXPECT_REDIS=false K6_REPORT_LABEL=spike-redis-down ... npm run perf:k6   # con Redis detenido
```

- Variables nuevas: `K6_SCENARIO` (`spike`, `sustained` o `all`, por defecto `all`: la carga sostenida y después el pico, sin solaparse), `K6_METRICS_TOKEN` (el `METRICS_TOKEN` de la API), `K6_EXPECT_REDIS` (`false` sustituye el umbral del Cache Hit Ratio por la exigencia de `cache.mode == "memory"`), `K6_SPIKE_VUS`, `K6_SPIKE_RAMP`, `K6_SPIKE_HOLD` y `K6_POOL_DRAIN_WAIT` (solo para humos; los valores del pico son los de arriba). `TARGET_URL` y las demás variables de la sección anterior no cambian; el reporte se llama como `K6_REPORT_LABEL` (por defecto el nombre del escenario).
- `GET /api/v1/metricas/rendimiento` solo existe si la API arranca con `METRICS_TOKEN` (16 caracteres o más; sin ella responde `404` como una ruta inexistente). Exige `Authorization: Bearer <METRICS_TOKEN>`: sin credencial o con otra responde `401` y un JWT de usuario no sirve. Responde `Cache-Control: no-store` y no consulta PostgreSQL ni Redis. Con compose, exporta `METRICS_TOKEN` en el shell antes de `docker compose up` (la variable solo llega al contenedor si está definida).
- Cuerpo: `cache` (`enabled`, `mode`, `health`, `hits`, `misses`, `bypass`, `errors`, `evictions`, `hitRatio`, y `redis` y `memory` con `hits`, `misses` y `hitRatio`) y `pool` (`driver`, `max`, `total`, `idle`, `waiting`, `errors`; `null` con memoria). `hitRatio = hits / (hits + misses)` a 4 decimales, `null` si no hubo lecturas, y excluye `bypass` y `errors`. Cada lectura se atribuye al origen real de su clave: con Redis caído cuenta en `memory`, nunca en `redis`.
- Límites: los contadores son por proceso y acumulados desde el arranque (con `npm run cluster` una lectura ve solo el proceso que responde, y el ratio incluye lo anterior a la corrida: reinicia la API antes de medir); la prueba oficial usa una sola réplica de `app`. No mide la espera del pool en milisegundos: usa `waiting` y la latencia HTTP.
- Umbrales del pico: `http_req_failed{scenario:spike}` `rate<0.01`, `http_5xx{scenario:spike}` `count==0`, `cache_hit_ratio` `>=0.8` (sobre `cache.redis.hitRatio` tras una pasada de calentamiento en `setup()`), `pg_pool_errors` `==0`, `pg_pool_waiting_after_spike` `==0`, `pg_pool_within_max` y `metrics_ok` `rate==1`, además de los oficiales. No se exige `waiting == 0` durante el pico.
- Simular Redis caído con compose: `docker compose stop redis` y reiniciar `app` para empezar con contadores en cero; la API sigue respondiendo, `health.services.cache` pasa a `degraded` y al volver Redis el modo regresa a `redis` sin reiniciar. Con `docker compose stop redis` el nombre `redis` deja de resolverse y cada reintento bloquea un hilo del pool de libuv varios segundos: con el valor por defecto de Node (4) la primera corrida dio 27 respuestas `500` por «Connection terminated due to connection timeout» (`perf/reports/k6/spike-redis-down-before.md`); el compose fija `UV_THREADPOOL_SIZE=16` en `app` y `worker` y la misma prueba dio 0.

Corrida oficial (1 dic 2026, compose con una réplica de `app`, `DATABASE_POOL_MAX=10`, dataset `standard` sembrado antes de cada corrida, host de 16 CPU y 29 GiB, k6 v2.4.0; detalle en `perf/reports/k6/spike.md` y `spike-redis-down.md`):

| Corrida                | Peticiones        | p(95) / p(99) / máx (ms) | Fallidas | 5xx | Cache Hit Ratio (Redis)  | Pool (pico `total` / `waiting` / 5 s después) |
| ---------------------- | ----------------- | ------------------------ | -------- | --- | ------------------------ | --------------------------------------------- |
| Pico, Redis disponible | 18 976 (731,03/s) | 14,65 / 22,25 / 197,21   | 0        | 0   | 99,96 %                  | 10 de 10 / 0 / 0, 0 errores                   |
| Pico, Redis detenido   | 19 216 (743,37/s) | 4,54 / 7,45 / 199,30     | 0        | 0   | no aplica (modo memoria) | 9 de 10 / 0 / 0, 0 errores                    |

Todos los umbrales de ambas corridas aprobaron, incluido p(95) < 50 ms de la lectura de métricas (3,70 y 1,92 ms), con 20 muestras del pool por corrida (`pg_pool_samples` `count>=10`). El ratio es alto porque el pico solo lee y la pasada de calentamiento llena la caché antes del pico; las escrituras (`POST /gastos`) invalidan el listado del hogar y bajarían el ratio, por eso el pico no escribe.

## Convención de rutas

Las rutas HTTP bajo `/api/v1` usan nombres en español; el código interno (clases, archivos, DTOs) sigue en inglés. Las tablas y columnas nuevas de hogares usan nombres en español (ver «Modelo de datos»). Mapa vinculante:

| Ruta                                           | Módulo interno                                                  |
| ---------------------------------------------- | --------------------------------------------------------------- |
| `/auth`, `/health`                             | ya implementadas                                                |
| `/usuarios`                                    | `User` y sus preferencias (`/usuarios/:id/preferencias`)        |
| `/monedas`, `/locales`                         | catálogos de las preferencias de presentación (solo lectura)    |
| `/grupohogares`                                | `Household` (hoy `Group`)                                       |
| `/grupos`                                      | contratos de negocio por grupo                                  |
| `/categoriagastos`, `/categories`              | `ExpenseCategory`                                               |
| `/gastos`, `/expenses`, `/participaciongastos` | `Expense`, `ExpenseParticipation`                               |
| `/presupuestos`, `/budgets`                    | `Budget`                                                        |
| `/prestamos`                                   | `Loan`, `LoanPayment` (sin alias en inglés)                     |
| `/inversiones`                                 | `Investment` y sus aportes y rendimientos (sin alias en inglés) |
| `/listas-compras`                              | `ShoppingList` y sus ítems (sin alias en inglés)                |
| `/contactos`                                   | `Contact` de la agenda privada (sin alias en inglés)            |
| `/pagos-recurrentes`                           | `RecurringPayment` y su calendario (sin alias en inglés)        |
| `/deudas-personales`                           | `PersonalDebt` y `DebtCollection` (sin alias en inglés)         |
| `/deudas-hogar`                                | `HouseholdDebt` y `HouseholdDebtCollection` (sin alias)         |
| `/liquidacionpagos`, `/liquidaciones`          | `Settlement` y saldos                                           |
| `/eventos`                                     | eventos de dominio (ver «Eventos de dominio»)                   |
| `/audit-logs`                                  | bitácora de auditoría (ver «Bitácora de auditoría»)             |
| `/reportes`, `/notificaciones`                 | reportes y notificaciones                                       |

Las rutas de cuentas, movimientos y compras a meses viven bajo `/api/v1` (`/accounts`, `/cuentas/cortes`, `/cuentas/:id/resumen`, `/cuentas/:id/pagos`, `/accounts/:accountId/movements`, `/compras-plazos`, `/installment-purchases/:id/cancel`) sin alias en español salvo `/compras-plazos` y `/cuentas/:id/resumen`, que son la familia en español de las compras a plazos y del resumen por cuenta (la primera conserva la ruta inglesa de cancelar). Las rutas heredadas `/api/accounts…` y `/api/installment-purchases…` se retiraron (responden `404`); solo se conservan `GET /api/health` y `GET /api/movements/export`.

## Documentación de la API

- `GET /api/docs`: Swagger UI, servido desde el propio servidor (sin CDN).
- `GET /api/docs-json`: documento OpenAPI 3.0 en JSON.

La documentación es pública y no requiere token. Cubre solo las rutas de `/api/v1`; las rutas heredadas bajo `/api/*` no están documentadas: solo se conservan `GET /api/health` y `GET /api/movements/export` (lista cerrada y verificada en `tests/openapi-routes-audit.test.ts`).

Para probar rutas protegidas: llama a `POST /auth/login`, copia el `accessToken` y pégalo en «Authorize» (esquema `bearerAuth`, JWT).

### Colección Postman

La colección se genera desde el documento OpenAPI, sin red ni servidor en marcha, y se versiona en `postman/`:

- `postman/sgfpc.postman_collection.json`: una petición por operación, agrupadas por etiqueta, con cuerpos de ejemplo y autenticación Bearer con `{{accessToken}}` (las rutas públicas van sin autenticación).
- `postman/sgfpc.postman_environment.json`: entorno con `baseUrl` (`http://localhost:3000`), `accessToken` vacío y `metricsToken` vacío (solo para `GET /metricas/rendimiento`, que usa ese token en lugar del JWT).

Para usarla, importa ambos archivos en Postman, elige el entorno y ejecuta `POST /auth/login` o `POST /auth/register`: su script de prueba guarda el `accessToken` y el resto de las peticiones lo envían como Bearer.

```bash
npm run postman:export   # regenera la colección y el entorno en postman/
```

Para añadir una ruta: declara su operación en `OPENAPI_OPERATIONS` (`src/presentation/openapi/openapi.ts`) y ejecuta `npm run postman:export`. Las pruebas fallan si una ruta de `/api/v1` no está documentada, si se documenta una que no existe, si una respuesta real no cumple su esquema o si `postman/` no coincide con el documento (`tests/openapi-routes-audit.test.ts`, `tests/openapi-contract.test.ts`, `tests/postman-collection.test.ts`).

Si npm ejecuta el _postinstall_ de telemetría de `@scarf/scarf` (dependencia de `swagger-ui-dist`), puedes desactivarlo con `SCARF_ANALYTICS=false`.

## Roles

El rol de sistema del usuario vive en `users.role`, viaja en `auth/me` y en los DTO de usuario, y es uno de tres valores:

| Valor interno (API y base) | Nombre expuesto        | Qué puede hacer                                                            |
| -------------------------- | ---------------------- | -------------------------------------------------------------------------- |
| `HOUSEHOLD_ADMIN`          | Administrador de Hogar | Todo lo del Miembro, más listar usuarios, ver a cualquiera y cambiar roles |
| `MEMBER`                   | Miembro / Roomie       | Todo lo del Lector, más crear y editar lo propio                           |
| `READER`                   | Lector                 | Solo consultar: su perfil y los recursos de lectura                        |

La jerarquía es acumulativa y está definida una sola vez en `src/domain/permissions.ts` (acción a roles). Los permisos `resource:*` gobiernan las rutas de negocio de «Recursos de negocio»: el rol de sistema es la compuerta de la ruta y el rol en el hogar decide sobre cada recurso.

| Permiso              | Lector | Miembro | Administrador de Hogar |
| -------------------- | :----: | :-----: | :--------------------: |
| `profile:read`       |   sí   |   sí    |           sí           |
| `users:read-self`    |   sí   |   sí    |           sí           |
| `users:read-any`     |        |         |           sí           |
| `users:list`         |        |         |           sí           |
| `users:change-role`  |        |         |           sí           |
| `resource:read`      |   sí   |   sí    |           sí           |
| `resource:write-own` |        |   sí    |           sí           |
| `resource:manage`    |        |         |           sí           |
| `audit:read`         |        |         |           sí           |

Todo endpoint protegido bajo `/api/v1` declara su política como primer manejador (`requireRole` o `requirePermission`), después de autenticar y antes de validar la entrada: el orden es 401, 403, 400/422 y 404. Una prueba recorre las rutas reales y falla si aparece una ruta sin política. Una denegación responde siempre `403` con el mismo cuerpo, sin revelar qué rol hace falta ni si el recurso existe.

| Método y ruta                    | Acceso                            | Éxito                                                  | Errores                                                                                       |
| -------------------------------- | --------------------------------- | ------------------------------------------------------ | --------------------------------------------------------------------------------------------- |
| `GET /api/v1/usuarios`           | Administrador de Hogar            | `200 { data, page, limit, total, totalPages }`         | `401`, `403`, `400` query inválida; `405` con `Allow: GET, HEAD, POST` para otros métodos     |
| `GET /api/v1/usuarios/:id`       | el propio usuario o administrador | `200` usuario                                          | `401`, `403` (otra persona, exista o no), `404` (administrador: no existe o `:id` no es UUID) |
| `PATCH /api/v1/usuarios/:id/rol` | Administrador de Hogar            | `200` usuario con el rol nuevo; `{ "role": "READER" }` | `401`, `403`, `400` cuerpo inválido, `404`, `409` auto-cambio o último administrador          |

El listado admite `page` (por defecto 1), `limit` (por defecto 20, máximo 100), `sortBy` (`createdAt`, `email` o `name`) y `order` (`ASC`, `DESC`, `asc` o `desc`; por defecto `createdAt` descendente). El cambio de rol es idempotente si el usuario ya tiene ese rol. Nadie puede cambiar su propio rol y el último Administrador de Hogar no puede degradarse: dos degradaciones simultáneas dejan siempre al menos uno.

**El rol se lee de la base en cada petición.** Un cambio de rol rige en la siguiente petición con el mismo token, sin volver a iniciar sesión, y un claim `role` dentro del token no influye. El refresh token no lleva el rol: cada renovación lo relee (ver «Sesión renovable»). Cada cambio de rol y cada `403` escriben una línea JSON de auditoría (`role_changed`, `access_denied`) sin tokens, correos ni cuerpos; además, cada `403` deja una entrada `access.denied` en la bitácora persistente e inmutable (ver «Bitácora de auditoría»).

Con las bases creadas antes de este cambio, ejecuta `npm run db:migrate`: la migración convierte `USER` en `MEMBER` y `ADMIN` en `HOUSEHOLD_ADMIN`, y su rollback devuelve `READER` a `USER` (el esquema anterior no puede representarlo).

**Primer administrador.** En desarrollo, `npm run db:seed` crea `admin@zephyrus.test` como Administrador de Hogar. En otros entornos, ascéndelo una vez con SQL y a partir de ahí usa `PATCH /api/v1/usuarios/:id/rol`:

```sql
UPDATE users SET role = 'HOUSEHOLD_ADMIN' WHERE email = 'persona@example.com';
```

Los roles dentro de un hogar (`GroupRole`: `GROUP_ADMIN`, `MEMBER`, `READER`) se convierten con `groupRoleToUserRole` y se evalúan contra la misma matriz (ver «Recursos de negocio»).

## Recursos de negocio

Rutas bajo `/api/v1` con nombres en español y campos en inglés (`groupId`, `amountInCents`). Todas exigen token. Las respuestas de error usan el sobre `{ error: { code, message, details? } }` con mensajes fijos; `details` solo aparece en validación.

| Recurso           | Rutas                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Hogares           | `GET, POST /grupohogares`; `GET, PATCH, DELETE /grupohogares/:id`                                                                                                                                                                                                                                                                                                                                                                               |
| Miembros          | `GET, POST /grupohogares/:id/miembros`; `PATCH, DELETE /grupohogares/:id/miembros/:usuarioId`                                                                                                                                                                                                                                                                                                                                                   |
| Categorías        | `GET, POST /categoriagastos`; `GET, PATCH, DELETE /categoriagastos/:id`                                                                                                                                                                                                                                                                                                                                                                         |
|                   | alias de las cinco anteriores: `GET, POST /categories`; `GET, PATCH, DELETE /categories/:id`                                                                                                                                                                                                                                                                                                                                                    |
| Usuarios          | `GET, POST /usuarios`; `GET, PATCH, DELETE /usuarios/:id`; `PATCH /usuarios/:id/rol`                                                                                                                                                                                                                                                                                                                                                            |
| Gastos            | `GET, POST /gastos`; `POST /gastos/repartir`; `GET, PATCH, DELETE /gastos/:id`; alias completo `GET, POST /expenses`; `POST /expenses/split`; `GET, PATCH, DELETE /expenses/:id`                                                                                                                                                                                                                                                                |
| Cuentas           | `GET, POST /accounts`; `GET, PUT, DELETE /accounts/:id`; `GET /cuentas/cortes`; `GET /cuentas/:id/resumen`; `POST, GET /cuentas/:id/pagos` (personales; ver «Abonos a tarjeta»)                                                                                                                                                                                                                                                                 |
| Movimientos       | `GET, POST /accounts/:accountId/movements`; `GET, PUT, DELETE /accounts/:accountId/movements/:movementId`; compras a plazos: `POST, GET /compras-plazos`; `POST /compras-plazos/simular`; `GET /compras-plazos/:id`; `PUT /compras-plazos/:id/fecha-asiento` y `POST .../simular`; `POST /compras-plazos/:id/adelantar` y `/cancelar` (`/:id/pagar` está obsoleta y no escribe); ruta inglesa vigente: `POST /installment-purchases/:id/cancel` |
| Participaciones   | `GET, POST /participaciongastos`; `GET, PATCH, DELETE /participaciongastos/:id`                                                                                                                                                                                                                                                                                                                                                                 |
| Liquidaciones     | `GET, POST /liquidacionpagos`; `GET, PATCH, DELETE /liquidacionpagos/:id`                                                                                                                                                                                                                                                                                                                                                                       |
|                   | alias de las cinco anteriores: `GET, POST /liquidaciones`; `GET, PATCH, DELETE /liquidaciones/:id`                                                                                                                                                                                                                                                                                                                                              |
|                   | transiciones y bitácora (ambos prefijos): `PATCH /:id/{calculada_pendiente,notificada,pagada_en_revision,verificada_liquidada,anulada}`; `PATCH /:id/estado`; `GET /:id/historial`                                                                                                                                                                                                                                                              |
| Préstamos         | `GET, POST /prestamos`; `GET /prestamos/:id`; `POST /prestamos/:id/liquidar`; `GET, POST /prestamos/:id/abonos` (ver «Préstamos entre miembros»)                                                                                                                                                                                                                                                                                                |
| Inversiones       | `GET, POST /inversiones`; `GET /inversiones/:id`; `GET, POST /inversiones/:id/aportes`; `GET, POST /inversiones/:id/rendimientos` (ver «Inversiones del hogar»)                                                                                                                                                                                                                                                                                 |
| Listas de compras | `GET, POST /listas-compras`; `GET /listas-compras/:id`; `GET, POST /listas-compras/:id/items`; `POST /listas-compras/:id/items/:itemId/comprar` (ver «Listas de compras del grupo»)                                                                                                                                                                                                                                                             |
| Presupuestos      | `GET, POST /presupuestos`; alias `GET, POST /budgets` (sin detalle, edición ni borrado)                                                                                                                                                                                                                                                                                                                                                         |
| Saldos            | `GET /grupos/:id/balance`; `GET /grupos/:id/balances`; `GET /grupos/:id/deudas`; `GET /grupos/:id/libreta`                                                                                                                                                                                                                                                                                                                                      |
| Resumen           | `GET /grupos/:id/resumen` (proyección de lectura; ver «Proyección CQRS»)                                                                                                                                                                                                                                                                                                                                                                        |
| Reportes          | `GET /reportes/balance`; `GET /reportes/distribucion-gastos`; `GET /reportes/gasto-vs-presupuesto`; `GET /reportes/analitica`; `GET /reportes/mensual`; exportación: `GET /reportes/exportar/excel`, `GET /reportes/exportar/pdf`, `GET /reportes/exportar/csv` y su alias `GET /reports/export-csv` (ver «Reportes»)                                                                                                                           |

### Cuentas, movimientos y compras a meses

Cuentas, movimientos y la cancelación de compras a meses cuelgan de `/api/v1` y pertenecen al **usuario del token**, no a un hogar: la propiedad se comprueba en la capa de aplicación, así que un recurso de otro usuario, inexistente, eliminado o con un id mal formado responde siempre el mismo `404 not_found` (también al administrador global y con el id en mayúsculas). Cada operación exige `RESOURCE_READ` (lectura) o `RESOURCE_WRITE_OWN` (escritura): el rol global `READER` lee lo suyo y recibe `403 forbidden` al escribir, exista o no el recurso. Los cuerpos son estrictos (`400` con el nombre del campo ante claves desconocidas, tipos erróneos o campos omitidos) y los ids citados en un cuerpo (`destinationAccountId`, `accountId`) deben ser UUID. Las fechas de un movimiento exigen ISO 8601 con zona horaria. Las compras a plazos (MSI) tienen su propia sección más abajo («Compras a plazos (MSI)»); la ruta inglesa `POST /installment-purchases/:id/cancel` sigue vigente y comparte controlador con `POST /compras-plazos/:id/cancelar`.

### Listado de movimientos

`GET /api/v1/accounts/:accountId/movements` responde `200` con la página `{ data, page, limit, total, totalPages }` (`data` es un arreglo de `Movement` con el DTO de siempre, `total` cuenta los movimientos que cumplen los filtros con independencia de `page` y `limit`, y `totalPages = ceil(total / limit)`, 0 si no hay ninguno) y `Cache-Control: no-store`. **Ruptura intencional:** antes devolvía un arreglo plano sin paginar; un cliente que lo leía como arreglo debe leer `data` y paginar con `limit` (máximo 100) para recorrer una cuenta grande. El resto de rutas de movimientos no cambia.

- **Paginación:** `page` (1 a 10000, defecto 1) y `limit` (1 a 100, defecto 20), enteros decimales sin signo ni espacios. Una `page` mayor que `totalPages` responde `200` con `data: []` y el `total` correcto.
- **Orden:** `sortBy` solo admite `id`, `date`, `amountInCents` y `createdAt` (defecto `date`) y `order` admite `ASC`, `DESC`, `asc` y `desc` (defecto `desc`, de modo que el movimiento más reciente va primero). El orden es total: los empates se resuelven por orden de inserción en la misma dirección, igual en memoria y en PostgreSQL.
- **Filtros** (se combinan con AND): `type` (`INCOME`, `EXPENSE` o `TRANSFER`, en mayúsculas exactas), `category` (valor de `MovementCategory`) y `from` y `to` (ISO 8601 con zona horaria, intervalo semiabierto `[from, to)` sobre `date`; `from` debe ser anterior a `to`). Un filtro sin coincidencias responde `200` con `total: 0`.
- **Transferencias:** una transferencia aparece en la cuenta de origen y en la de destino, y `type=TRANSFER` la encuentra en ambas.
- **Errores:** un valor fuera de rango, no numérico, repetido o fuera de la lista blanca, y cualquier otro parámetro de consulta (`groupId`, `q`, `Page`), responde `400 invalid_request` con `details` por parámetro y sin repetir el valor recibido. La validación corre después de autenticar y autorizar y antes de comprobar la propiedad: una consulta inválida sobre una cuenta ajena da `400`; con consulta válida, una cuenta ajena, inexistente o con id mal formado da el mismo `404 not_found`, también al administrador global. `POST` sigue rechazando cualquier parámetro de consulta y `405` conserva `Allow: GET, HEAD, POST`.
- **Rendimiento:** la página y su conteo se apoyan en `ix_movements_account_date`, `ix_movements_destination_date` y los índices por cuenta (BitmapOr y ordenación acotada a una cuenta, sin `Seq Scan`, comprobado con `EXPLAIN` en `tests/integration/explain.itest.ts`); no hay caché de movimientos, así que un alta, edición o borrado se ve de inmediato.

### Resumen por cuenta

`GET /api/v1/cuentas/:id/resumen` devuelve el resumen de una cuenta propia (RF-19) como objeto simple, sin `{ data }` ni `userId`, con `Cache-Control: no-store`. Junto con `GET /cuentas/cortes` es una de las dos rutas bajo `/cuentas` (`/cuentas`, `/cuentas/:id`, `/accounts/:id/resumen` y `/accounts/:id/summary` responden `404`) y no acepta parámetros de consulta (`400 invalid_request`); otros métodos responden `405` con `Allow: GET, HEAD`. Sigue la convención de los recursos personales: una cuenta ajena, inexistente, eliminada o con id mal formado (también en mayúsculas) responde el mismo `404 not_found`, incluso al administrador global, y el rol global `READER` lee sus propias cuentas (`200`).

Campos: `accountId`, `name`, `type`, `balanceInCents`, `balanceInFavorInCents`, `creditLimitInCents` y `availableCreditInCents` (`null` salvo `CREDIT`), `installmentDebtInCents`, `totalDebtInCents`, `cutOffDay`, `nextCutOffDate` y `daysUntilCutOff` (los tres `null` si la cuenta no tiene día de corte; ver «Cortes de tarjeta»), `paymentDueDays`, `nextPaymentDueDate`, `currentPaymentDueDate` y `daysUntilPaymentDue` (la ventana de pago tras el corte, `null` sin días para pagar; ver «Días para pagar»), `nextInstallmentsTotalInCents` y `pendingInstallments`. Cada parcialidad pendiente es `{ purchaseId, description, totalInstallments, paidInstallments, advancedInstallments, remainingInstallments, monthlyPaymentInCents, remainingDebtInCents, startDate, nextChargeDate }`, solo de compras activas, ordenadas por fecha de alta y luego por `purchaseId`; las liquidadas y canceladas no aparecen; `nextChargeDate` es la fecha civil del próximo cargo automático.

- **Saldo y deuda:** en `CREDIT`, `balanceInCents` es la deuda ya **cargada** a la tarjeta (negativa si hay saldo a favor, que `balanceInFavorInCents = max(-saldo, 0)` expone) y `availableCreditInCents = creditLimitInCents - max(balanceInCents, 0) - installmentReservedInCents`: el saldo a favor no amplía el límite. En `DEBIT` y `CASH` es dinero disponible y `totalDebtInCents` es `0`.
- **Deuda a plazos (reserva):** `installmentDebtInCents` suma `remainingDebtInCents` de las compras activas y coincide con `installmentReservedInCents` de la cuenta: es deuda aún no cargada que ya reduce el crédito disponible desde el alta de la compra.
- **Deuda total:** en `CREDIT`, `totalDebtInCents = max(balanceInCents, 0) + installmentDebtInCents` (nunca negativa y sin netear el saldo a favor). Cargar, pagar o adelantar una mensualidad no la cambia (pasa de reserva a saldo), un ingreso la baja exactamente su monto hasta llegar a 0 y luego crece `balanceInFavorInCents`, y cancelar una compra libera su reserva y abona lo ya cargado. Se cumple siempre `creditLimit = availableCredit + max(balance, 0) + installmentDebt`.
- **Próxima ronda:** `nextInstallmentsTotalInCents` suma lo que se cargará hasta la próxima apertura de ciclo, incluida: compras activas con `nextChargeDate` no posterior a ella, también las vencidas sin procesar (una mensualidad por compra).
- **Coherencia con reportes:** `GET /reportes/balance` suma por usuario lo que este resumen da por cuenta (`personal.creditUsedInCents` es la suma de `max(saldo, 0)` de las tarjetas, `creditBalanceInFavorInCents` la de `max(-saldo, 0)` e `installmentDebtInCents` la de la reserva).
- **Consistencia:** es una lectura sin caché, bloqueos ni eventos; la cuenta y las compras se leen por separado, así que el resumen no es una instantánea transaccional: durante una escritura concurrente puede reflejar el estado anterior o el posterior, y el siguiente `GET` es consistente.

### Cortes de tarjeta

La fecha de corte de cada cuenta ya se guardaba como `cutOffDay` (1 a 31, opcional, en el alta y la edición de `/accounts`); RF-41 añade el cálculo del próximo corte, su listado y un aviso de pago con anticipación. El cálculo es de dominio puro (`nextCutOffDate`) y trabaja con fechas civiles `YYYY-MM-DD`, sin horas.

- **Día efectivo:** el corte de un mes es `min(cutOffDay, último día del mes)`: el 31 vale 30 en abril, junio, septiembre y noviembre, 28 en febrero y 29 en febrero bisiesto (los días 29 y 30 se ajustan igual). El próximo corte es la menor fecha efectiva mayor o igual que hoy: un corte que cae hoy es el próximo (`daysUntilCutOff = 0`) y al día siguiente salta al mes siguiente (con cruce de año).
- **Zona de negocio:** «hoy» es la fecha civil del instante actual en `America/Mexico_City` (la misma zona de los reportes), de modo que a las 23:30 locales del 31 de enero sigue siendo 31 de enero aunque en UTC ya sea 1 de febrero.
- **Listado:** `GET /api/v1/cuentas/cortes` responde `200` con `Cache-Control: no-store` y un arreglo sin envelope con una fila por cuenta **propia** que tenga `cutOffDay` (de cualquier tipo, también débito): `{ accountId, name, type, cutOffDay, nextCutOffDate, daysUntilCutOff, balanceInCents, creditLimitInCents, availableCreditInCents, installmentsDueAtCutOffInCents, paymentDueDays, nextPaymentDueDate, currentPaymentDueDate, daysUntilPaymentDue }` (los cuatro últimos, `null` sin días para pagar; ver «Días para pagar»), ordenado por `nextCutOffDate`, luego `name` y `accountId`; `[]` si ninguna tiene corte. El parámetro opcional `dias` (entero de 0 a 366) deja solo las cuentas con `daysUntilCutOff <= dias`; cualquier otro parámetro, o un `dias` no entero, fuera de rango o repetido, da `400 invalid_request`. Sin token da `401`; el lector global y el administrador global leen solo sus propias cuentas (nunca las ajenas ni las de otros miembros del hogar); otros métodos dan `405` con `Allow: GET, HEAD`. `/accounts/cortes`, `/cuentas/cortes/:id` y `/cuentas/:id/cortes` no existen (`404`).
- **Aviso de pago:** cada `NOTIFICATIONS_CUTOFF_SCAN_INTERVAL_MS` (1 h) el worker, embebido o independiente, lee por lotes de `NOTIFICATIONS_CUTOFF_SCAN_BATCH` las tarjetas `CREDIT` con corte de todos los usuarios y encola `notification.card-cutoff` con `{ accountId, cutOffDate }` y `jobId = cutoff-<cuenta>-<fecha>` para las que faltan `NOTIFICATIONS_CUTOFF_LEAD_DAYS` días (3) o menos. El handler relee la cuenta y crea una notificación `CARD_CUTOFF_REMINDER` en la bandeja del dueño (`accountId`, `cutOffDate`, `amountInCents` = saldo usado al procesar más las mensualidades que traerá el corte y un mensaje como «Tu tarjeta Visa corta el 15/12/2026 (en 3 días). Saldo usado: $1,250.00. Paga a tiempo para evitar intereses.»). Se emite **una vez por tarjeta y fecha de corte** (índice único parcial `uq_notificaciones_corte_usuario`) aunque haya varios barridos, reintentos, reinicios o dos workers. No es retroactivo: un corte ya pasado no avisa, y una tarjeta creada o editada dentro de la ventana avisa en el siguiente barrido. **Avisa por saldo usado más mensualidades por cargar (neto del saldo a favor) y no avisa si ese total es 0 o menor**; con mensualidades el mensaje añade «Mensualidades por cargar en este corte: $X.»; y si el dueño cambia el día de corte o borra la cuenta entre el barrido y el handler, el aviso de la fecha antigua se descarta; el siguiente barrido encola la correcta. La bandeja conserva el aviso aunque la cuenta se borre después. Un fallo de Redis o de la base nunca afecta a las rutas HTTP: el siguiente barrido reintenta.
- **Bandeja generalizada:** `CARD_CUTOFF_REMINDER` es un tipo más de `NotificationType`; aparece en `GET /notificaciones`, cuenta en `unread-count`, se filtra con `tipo=CARD_CUTOFF_REMINDER` y se marca leída con los endpoints existentes. El DTO conserva sus campos y gana `accountId` y `cutOffDate`; `settlementId`, `groupId` y `actorUserId` son `null` en los avisos de corte y `accountId` y `cutOffDate` lo son en los de liquidación. La migración `card-cutoff-notifications` es reversible (su `down` borra los avisos de corte) y un `CHECK` impone que una fila es de liquidación o de corte, nunca mezcla; `ix_accounts_credit_cut_off` acelera el barrido.
- **Barrido manual:** `npm run notifications:cutoffs` (necesita Redis y `PERSISTENCE_DRIVER=postgres`) ejecuta un barrido e imprime `{"found":1,"enqueued":1,"duplicates":0,"failed":0}`; sale con `0` aunque haya `failed` y con `1` ante configuración inválida, cola o persistencia en `memory`, o Redis o base inaccesibles. En el contenedor: `docker compose --env-file .env -f docker-compose.yml exec worker node dist/infrastructure/notifications/cli/cutoffs.js`.
- **Límites:** el aviso sale `NOTIFICATIONS_CUTOFF_LEAD_DAYS` días antes del **corte** (la fecha límite de pago, si la cuenta la tiene, se describe en «Días para pagar»), sin correo, SMS, push ni mensajes WebSocket, ni anticipación por usuario, ni avisos en cuentas que no son `CREDIT`.

### Días para pagar

Una tarjeta `CREDIT` con `cutOffDay` puede guardar `paymentDueDays`: cuántos días **naturales** después del corte vence el pago (entero de 1 a 28; opcional, `null` por defecto). Se envía en `POST /accounts` y `PUT /accounts/:id` y se devuelve en el recurso de cuenta (`paymentDueDays: number | null`).

- **Reglas:** fuera de 1 a 28, no entero o texto da `400 invalid_request`; en el alta, en una cuenta que no es `CREDIT` o sin `cutOffDay` también da `400`. En la edición, omitirlo lo conserva y `null` lo borra; un valor en una cuenta que no es `CREDIT`, sin `cutOffDay` resultante, o quitar `cutOffDay` conservando los días da `409`, salvo que la misma petición envíe `paymentDueDays: null`.
- **Ventana de pago:** el límite de un corte `C` es `C + paymentDueDays` días civiles (puede caer en el mes siguiente o en otro año). El **corte vigente** es el último corte estrictamente anterior a hoy; mientras `hoy <= corte vigente + paymentDueDays` la ventana está abierta y `currentPaymentDueDate` y `daysUntilPaymentDue` (0 el último día) la describen; después valen `null`. `nextPaymentDueDate` es el límite del próximo corte. Ejemplo con corte el 15 y 20 días, hoy 16/12/2026: `currentPaymentDueDate = 2027-01-04`, `daysUntilPaymentDue = 19`, `nextPaymentDueDate = 2027-02-04`; el 04/01/2027 queda `0` y el 05/01/2027 la ventana está cerrada. Con 28 días el límite nunca pasa del corte siguiente.
- **Consultas:** `GET /cuentas/cortes` y `GET /cuentas/:id/resumen` añaden `paymentDueDays`, `nextPaymentDueDate`, `currentPaymentDueDate` y `daysUntilPaymentDue`; las cuentas de débito o efectivo y las tarjetas sin días devuelven los cuatro en `null`. El filtro `dias` de los cortes sigue usando solo `daysUntilCutOff`. Las fechas se calculan al leer (zona `America/Mexico_City`, días naturales, sin feriados) y no se guardan.
- **Aviso de corte:** si la cuenta tiene `paymentDueDays`, el mensaje de `CARD_CUTOFF_REMINDER` añade «Después del corte tendrás 20 días para pagar, hasta el 04/01/2027.» entre la fecha de corte y el saldo; el handler lee los días vigentes al procesar. La fecha límite vive solo en el texto: la notificación no gana campos.
- **El cliente decide cuándo recordar:** el servidor no emite avisos adicionales cerca de la fecha límite; un cliente web o móvil lee `daysUntilPaymentDue` y las fechas y programa sus propios recordatorios. «Pagada» no es un estado: el saldo usado en `0` es la única señal.
- **Persistencia:** la migración `card-payment-due-days` agrega `accounts.payment_due_days` (`smallint NULL`) con los `CHECK` `ck_accounts_payment_due_days` (1 a 28) y `ck_accounts_payment_due_credit_cutoff` (solo `CREDIT` con `cut_off_day`); su `down` los elimina junto con la columna (los días guardados se pierden). `accountSnapshot` incluye `paymentDueDays` en los eventos y la auditoría de cuentas.

### Abonos a tarjeta

`POST /api/v1/cuentas/:id/pagos` abona parcial o totalmente a la tarjeta `CREDIT` `:id` desde una cuenta propia de débito o efectivo, y `GET /api/v1/cuentas/:id/pagos` lista los pagos recibidos. Son rutas personales: la tarjeta y el origen deben ser del usuario del token, y una ajena, inexistente o con id mal formado responde el mismo `404 not_found`, también al administrador global. El rol global `READER` lee (`GET`) pero no paga (`403`). Los demás métodos responden `405` con `Allow: GET, HEAD, POST`.

- **Cuerpo:** `{ "sourceAccountId": "<uuid>", "amountInCents": 25000, "description": "opcional", "date": "opcional ISO 8601 con zona" }`, sin claves adicionales. `amountInCents` es un entero positivo; `description` (1 a 1000 caracteres) vale `Card payment: <nombre de la tarjeta>` si se omite; `date` vale el instante actual.
- **Efecto:** en una sola transacción crea un movimiento `TRANSFER` (origen a tarjeta, sin categoría), resta el monto del origen y de la deuda de la tarjeta y emite `movement.created`. Responde `201 { payment, card, sourceAccount }`: `payment` es el movimiento, `card` trae `accountId`, `balanceInCents`, `balanceInFavorInCents`, `availableCreditInCents` e `installmentReservedInCents` ya actualizados, y `sourceAccount` el saldo del origen.
- **Origen:** solo `DEBIT` o `CASH` propia. Una tarjeta como origen (sería un adelanto de efectivo), el origen igual a la tarjeta, una tarjeta destino que no es `CREDIT` o un origen sin saldo suficiente responden `409`, sin cambios.
- **Tope a la deuda:** el monto no puede superar la deuda cargada `max(balanceInCents, 0)`. Un pago mayor, o con la deuda en `0` o con saldo a favor, responde `409` sin cambios; el pago exacto deja el saldo en `0`. El `409` lleva el mensaje fijo de siempre y no el máximo: el cliente lo lee en `balanceInCents` de `GET /accounts/:id` o de `GET /cuentas/:id/resumen`.
- **Compras a plazos intactas:** la reserva de compras a plazos no es deuda pagable con esta ruta y la mensualidad del ciclo se sigue cobrando completa, una vez por ciclo (cargo automático al abrirlo), sumándose al saldo después del pago. Para adelantar una compra a plazos se usa `POST /compras-plazos/:id/adelantar`.
- **No es ingreso ni gasto:** `GET /reportes/mensual` suma el pago solo en `cardPayments` del mes de su `date`; `GET /reportes/balance`, `GET /cuentas/:id/resumen` y `GET /cuentas/cortes` reflejan el saldo nuevo de inmediato (nada de este flujo se cachea). Un aviso `CARD_CUTOFF_REMINDER` ya emitido no se retira; si al procesar el corte el saldo más las mensualidades es `0` o menos, no se emite.
- **Sin idempotencia:** no hay `Idempotency-Key`: dos envíos iguales son dos pagos mientras quepan en la deuda, y repetir un pago total responde `409`. No hay anulación (un error se corrige con un movimiento manual) ni pago mínimo, intereses o pago programado.
- **Historial:** `GET /cuentas/:id/pagos` responde `{ data, page, limit, total, totalPages }` con las transferencias entrantes a la tarjeta (también las creadas antes por `/accounts/:accountId/movements`), cada una como `{ id, sourceAccountId, amountInCents, description, date, createdAt }`. Acepta `page`, `limit`, `from` y `to` (intervalo `[from, to)` sobre `date`) y `sortBy` (`id`, `date`, `amountInCents`, `createdAt`; defecto `date` descendente con `id` como desempate) y `order`; cualquier otro parámetro responde `400`. Una cuenta propia que no es `CREDIT` responde `409`.
- **Diferencia con la transferencia:** `POST /accounts/:accountId/movements` con `type=TRANSFER` hacia una tarjeta sigue existiendo sin tope ni regla de origen (puede dejar saldo a favor); esta ruta es la forma validada de pagar.
- **Persistencia:** sin migración; un pago es el mismo movimiento `TRANSFER` ya soportado y el historial usa `ix_movements_destination_date`.
- **Concurrencia:** origen y tarjeta se bloquean en orden de id antes de insertar el movimiento y el tope se evalúa sobre el saldo bloqueado: pagos simultáneos cuya suma excede la deuda terminan en los que caben y `409` el resto, sin saldo negativo ni interbloqueos.

### Contactos

Agenda privada de cada usuario bajo `/api/v1/contactos` (sin alias en inglés: `/api/v1/contacts` responde `404`). Un contacto es un nombre y un correo opcional; **no** se vincula con usuarios registrados ni se compara con ellos. Son rutas personales: un contacto de otro usuario, uno inexistente y un id mal formado responden el mismo `404 not_found`, también al administrador global. El rol global `READER` lee su propia agenda pero no escribe (`403`). Ninguna respuesta se cachea (`Cache-Control: no-store`).

| Operación                       | Efecto                                                    | Éxito |
| ------------------------------- | --------------------------------------------------------- | ----- |
| `POST /contactos`               | Crea un contacto activo                                   | `201` |
| `GET /contactos`                | Lista los propios (`estado`, `buscar`, `sortBy`, `order`) | `200` |
| `GET /contactos/:id`            | Detalle                                                   | `200` |
| `PATCH /contactos/:id`          | Cambia `name` y/o `email` (`null` quita el correo)        | `200` |
| `POST /contactos/:id/archivar`  | Lo saca del listado por defecto y libera el nombre        | `200` |
| `POST /contactos/:id/restaurar` | Lo vuelve a activar                                       | `200` |
| `DELETE /contactos/:id`         | Borrado físico, solo si nunca se usó en una deuda         | `204` |

- **Cuerpo:** `{ "name": "Luis Pérez", "email": "luis@example.com" }`, sin claves adicionales. `name` se recorta y tiene de 1 a 100 caracteres; `email` es opcional, de hasta 254 caracteres, y se guarda en minúsculas. La respuesta es `{ id, name, email, archived, archivedAt, createdAt, updatedAt }`. Los demás métodos responden `405` con `Allow: GET, HEAD, POST` en la colección, `GET, HEAD, PATCH, DELETE` en `/:id` y `POST` en `archivar` y `restaurar`, que rechazan un cuerpo con campos (`400`).
- **Listado:** `{ data, page, limit, total, totalPages }`. `estado` es `ACTIVE` (defecto), `ARCHIVED` o `ALL`; `buscar` (1 a 100 caracteres) es una subcadena del nombre o del correo sin distinguir mayúsculas ni espacios repetidos, y `%` y `_` valen como texto; `sortBy` es `name` (defecto, ascendente) o `createdAt`, con `id` como desempate.
- **Unicidad:** el correo es único por usuario entre activos y archivados; el nombre, normalizado (recortado, espacios colapsados, sin distinguir mayúsculas), es único entre los activos. Un duplicado responde `409`; archivar libera el nombre y restaurar con el nombre ya tomado responde `409`.
- **Límites:** 200 contactos activos y 1000 en total por usuario (`409` al exceder, también al restaurar). El alta se serializa por usuario con un bloqueo, de modo que la concurrencia no los rebasa.
- **Archivado, edición y borrado:** un contacto archivado no se edita (`409`); repetir `archivar` o `restaurar` responde `409`. El puerto `ContactUsage` decide si el contacto tiene deudas: con deudas abiertas no se archiva ni se cambia su correo, y con cualquier deuda en su historial no se borra (se archiva). Hoy no existen deudas con contactos, así que el adaptador vigente siempre permite la acción.
- **Integridad con usuarios:** `DELETE /usuarios/:id` responde `409` si el usuario tiene contactos, igual que con cuentas.
- **Eventos y bitácora:** cada alta, edición, archivado, restauración y borrado emite `contact.created`, `contact.updated`, `contact.archived`, `contact.restored` y `contact.deleted` en la misma transacción (agregado `contact`, personal: solo lo ve su autor, nunca el administrador). La instantánea guarda `id`, `name` y `archived`; el correo nunca entra en eventos ni en la bitácora.
- **Persistencia:** la migración reversible `create-contacts` crea `contactos` (`ck_contactos_*`, índice único parcial por correo y por nombre normalizado activo) y amplía los `CHECK` de `eventos_dominio` y `audit_logs`; su `down` borra los eventos y las entradas de contactos antes de restaurarlos.

### Pagos recurrentes

Recordatorios de pagos periódicos de cada usuario bajo `/api/v1/pagos-recurrentes` (sin alias en inglés). **Un pago recurrente no cobra solo ni avisa**: define un calendario (semanal, mensual o anual) y el usuario confirma cada ocurrencia cuando paga; solo esa confirmación crea un movimiento. Son rutas personales: un pago o una cuenta ajenos, inexistentes o con id mal formado responden el mismo `404 not_found`, también al administrador global; el rol global `READER` lee lo propio pero no escribe (`403`) y ninguna respuesta se cachea (`Cache-Control: no-store`).

| Ruta                                         | Qué hace                                                                            | Éxito |
| -------------------------------------------- | ----------------------------------------------------------------------------------- | ----- |
| `POST /pagos-recurrentes`                    | Da de alta un pago (`name`, `amountInCents`, `frequency`, `payDay`, `accountId`)    | `201` |
| `GET /pagos-recurrentes`                     | Lista los propios (`accountId`, `frequency`, `category`, `sortBy`, `order`)         | `200` |
| `GET /pagos-recurrentes/ocurrencias`         | Calendario `[from, to)` de hasta 366 días, con confirmadas, vencidas y futuras      | `200` |
| `GET /pagos-recurrentes/:id`                 | Detalle con `nextDueDate`, la próxima ocurrencia sin confirmar                      | `200` |
| `PUT /pagos-recurrentes/:id`                 | Reemplaza el pago; los movimientos ya confirmados no cambian                        | `200` |
| `DELETE /pagos-recurrentes/:id`              | Da de baja el pago y conserva sus movimientos, desvinculados                        | `204` |
| `POST /pagos-recurrentes/:id/confirmaciones` | Confirma una ocurrencia: crea el egreso y responde `{ movement, posting, account }` | `201` |

- **Calendario:** `WEEKLY` usa `payDay` de 1 (lunes) a 7 (domingo); `MONTHLY` el día 1 a 31, ajustado al último día en los meses cortos; `YEARLY` exige `payMonth` y un día válido para ese mes (el 29 de febrero cae el 28 en los años comunes). Toda ocurrencia es posterior o igual a `startDate` (hoy por omisión). El calendario se deriva: solo la confirmación se guarda.
- **Confirmar:** `{ occurrenceDate, paidAt?, postedDate?, amountInCents?, description? }`. La ocurrencia debe estar en el calendario y no pasar de la primera igual o posterior a hoy (`409` si no). Confirmar dos veces la misma ocurrencia, o sin saldo o crédito suficiente, responde `409` sin cambios. El monto por omisión es el del pago (se puede cambiar para servicios de monto variable) y el saldo cambia al confirmar.
- **Fecha de pago y fecha de asiento:** `paidAt` es cuándo pagó el usuario; `postedDate` (fecha civil) es cuándo el banco asienta el cargo. Por omisión es el día del pago más `processingDays` del pago (0 a 10); debe estar entre el día del pago y 30 días después (`400`). Mientras `postedDate` sea posterior a hoy, `posting.status` es `IN_PROCESS`; después, `POSTED`. Los movimientos y las ocurrencias confirmadas exponen `postedDate`, `recurringPaymentId` y `occurrenceDate`.
- **Ciclo de la tarjeta:** en una tarjeta `CREDIT` con `cutOffDay`, `posting.statement` indica el corte al que cuenta el cargo según la fecha de asiento y el límite de pago. Ejemplo: corte el 15, pago el 12 de diciembre con asiento el 16: el cargo queda `IN_PROCESS`, `cutOffDate` es el 15 de enero y `shiftedToNextCycle` es `true`; sin demora cuenta en el corte del 15 de diciembre. El ciclo siempre se deriva, nunca se guarda.
- **Contrato para el resumen de próximos pagos y la vista por ciclo:** los próximos pagos salen de `GET /pagos-recurrentes/ocurrencias` (`UPCOMING` y `OVERDUE`; `date` es la fecha límite funcional). La vista por ciclo asigna una ocurrencia proyectada (sin confirmar) al corte de la cuenta para `date + processingDays` y un movimiento real al corte de `postedDate` (o de la fecha de pago si no hay), marcando `shiftedToNextCycle` cuando difieren; esa asignación usa `statementCutOffFor`, que vive en el dominio sin E/S.
- **Corrección manual:** `POST` y `PUT` de movimientos aceptan `postedDate` (fecha civil o `null`; `PUT` que lo omite lo deja en `null`; `400` en transferencias). Corregirlo en un movimiento confirmado mueve su ciclo derivado.
- **Movimientos vinculados:** editar uno conserva el vínculo y cambiar su tipo responde `409`; borrarlo reabre la ocurrencia, que vuelve a poder confirmarse. La API de movimientos no acepta los campos de vínculo.
- **Límites e integridad:** 100 pagos por usuario (`409`; el alta se serializa por usuario). Una cuenta que es la de cargo de algún pago no se borra (`409`); cambiar la cuenta del pago o borrar el pago la libera.
- **Concurrencia:** confirmar bloquea primero el pago y después la cuenta; confirmaciones simultáneas de la misma ocurrencia terminan en un solo `201`, y un índice único parcial por `(recurring_payment_id, occurrence_date)` es la última defensa.
- **Eventos y bitácora:** alta, edición y baja emiten `recurring_payment.created`, `recurring_payment.updated` y `recurring_payment.deleted` en la misma transacción (agregado `recurring_payment`, personal: solo lo ve su autor, nunca el administrador); la confirmación emite solo `movement.created`.
- **Persistencia:** la migración reversible `recurring-payments` crea `pagos_recurrentes` (`ck_pagos_recurrentes_*`), añade `posted_date`, `recurring_payment_id` y `occurrence_date` a `movements` con su índice único parcial y amplía los `CHECK` de `eventos_dominio` y `audit_logs`; su `down` borra los eventos y las entradas de pagos recurrentes antes de restaurarlos.

### Preferencias de usuario

Preferencias de presentación de cada usuario bajo `/api/v1/usuarios/:id/preferencias`, más los catálogos `GET /api/v1/monedas` y `GET /api/v1/locales` (sin alias en inglés). **Son solo de presentación: la moneda preferida no convierte montos ni cambia ningún cálculo.** Los montos del servidor siguen siendo centavos enteros sin moneda; pasar de `MXN` a `USD` hace que el cliente formatee los mismos centavos con otro símbolo, la cifra no cambia (no hay tipos de cambio ni multimoneda por cuenta). El `locale` tampoco traduce nada: los mensajes de error, los `code`, los nombres de categorías y los textos de notificación siguen como hoy; solo informa al cliente cómo formatear fechas, números e importes con `Intl`.

| Ruta                               | Qué hace                                                                                 | Éxito |
| ---------------------------------- | ---------------------------------------------------------------------------------------- | ----- |
| `GET /usuarios/:id/preferencias`   | Preferencias efectivas `{ userId, currency, theme, locale, updatedAt }`                  | `200` |
| `PATCH /usuarios/:id/preferencias` | Fusiona solo las claves enviadas; `null` reinicia una preferencia a su valor por defecto | `200` |
| `GET /monedas`                     | Catálogo cerrado de 15 monedas ISO 4217 de 2 decimales (`code`, `name`, `minorUnits`)    | `200` |
| `GET /locales`                     | Catálogo cerrado de 7 etiquetas `idioma-REGIÓN` (`code`, `name`)                         | `200` |

```bash
# Guardas moneda, tema e idioma regional; lo no enviado no se toca
curl -s -X PATCH $BASE/usuarios/<tu-id>/preferencias -H "authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' -d '{"currency":"USD","theme":"DARK","locale":"en-US"}'
# {"userId":"<tu-id>","currency":"USD","theme":"DARK","locale":"en-US","updatedAt":"2026-12-11T15:01:00.000Z"}

# null reinicia a su valor por defecto (locale vuelve a es-MX)
curl -s -X PATCH $BASE/usuarios/<tu-id>/preferencias -H "authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' -d '{"locale":null}'
```

- **Valores:** `currency` (código del catálogo, en mayúsculas exactas; defecto `MXN`), `theme` (`LIGHT`, `DARK` o `SYSTEM`; defecto `LIGHT`) y `locale` (etiqueta del catálogo con la grafía exacta `ll-RR`; defecto `es-MX`). Un valor fuera del catálogo, minúsculas, una clave desconocida, un cuerpo vacío `{}` o un parámetro de consulta responden `400` con `details`. No se normaliza nada.
- **Sin fila, valores por defecto:** nadie tiene fila hasta su primer `PATCH` que cambia algo; cambiar un valor por defecto en el futuro afecta a quien no lo haya fijado. Una fila con un valor retirado del catálogo se lee con el valor por defecto de esa clave y el siguiente cambio la depura.
- **Idempotencia:** un `PATCH` que no cambia ninguna preferencia efectiva responde `200` sin escribir, sin mover `updatedAt` y sin evento.
- **Privacidad:** son rutas personales: todo rol autenticado (incluido el lector global) lee y edita las propias; las de otro usuario, de un usuario inexistente o con id mal formado responden el mismo `404 not_found`, también al administrador global, sin consultar la fila ajena. Ninguna respuesta se cachea (`Cache-Control: no-store`); `PUT`, `POST` y `DELETE` responden `405` con `Allow: GET, HEAD, PATCH`.
- **Catálogos:** `GET /monedas` y `GET /locales` están disponibles para cualquier rol autenticado, sin paginación ni parámetros. Las monedas excluyen las de 0 o 3 decimales (p. ej. `JPY`, `KWD`) porque el backend solo maneja centavos; no existe moneda por grupo y dos miembros con monedas distintas ven el mismo importe compartido con símbolos distintos.
- **Eventos y bitácora:** un `PATCH` con cambios emite `user_preferences.updated` en la misma transacción (agregado `user_preferences`, personal: solo lo ve su autor, nunca el administrador) con `before`/`after` efectivos y `payload.changed` (claves cuya preferencia explícita cambió; fijar el valor que ya era el defecto cuenta como cambio).
- **Persistencia y baja:** la tabla `preferencias_usuario` guarda un objeto JSON disperso por usuario (solo claves explícitas; `ck_preferencias_usuario_*`) y se borra con el usuario (`ON DELETE CASCADE`); no bloquea la baja. Añadir una preferencia nueva es un cambio de código, no de migración. La migración reversible `user-preferences` crea la tabla y amplía los `CHECK` de `eventos_dominio` y `audit_logs`; su `down` borra antes los eventos y las entradas del agregado nuevo.
- **Concurrencia:** el `PATCH` bloquea la fila del usuario (`users`, `FOR UPDATE`), también cuando aún no hay fila de preferencias: dos `PATCH` simultáneos de claves distintas conservan ambos cambios y un `PATCH` concurrente con la baja termina en `200` seguido de borrado completo o en `404`.

### Deudas personales

Cuentas por cobrar de cada usuario con sus contactos bajo `/api/v1/deudas-personales` (sin alias en inglés). Son rutas personales: una deuda ajena, inexistente o con id mal formado responde `404 not_found`, el rol global `READER` recibe `403` al escribir y ninguna respuesta se cachea.

| Método y ruta                        | Efecto                                                                                        | Respuesta                                   |
| ------------------------------------ | --------------------------------------------------------------------------------------------- | ------------------------------------------- |
| `POST /deudas-personales`            | Crea la deuda desde `source` (`MOVEMENT`, `NEW_EXPENSE`, `INSTALLMENT_PURCHASE`, `CASH_LOAN`) | `201`, `200` si repite la `Idempotency-Key` |
| `GET /deudas-personales`             | Lista con `estado`, `contactId`, `accountId`, `from`, `to`, orden y paginación                | `200`                                       |
| `GET /deudas-personales/resumen`     | Total por cobrar, exigible ahora y por contacto                                               | `200`                                       |
| `GET /deudas-personales/:id`         | Detalle con cuotas si nació de una compra a plazos                                            | `200`                                       |
| `POST /deudas-personales/:id/cobros` | Registra un cobro parcial o total como `INCOME` en la cuenta de cobro                         | `201`                                       |
| `GET /deudas-personales/:id/cobros`  | Cobros, el más reciente primero                                                               | `200`                                       |
| `POST /deudas-personales/:id/anular` | Anula una deuda `ACTIVE`; el préstamo de efectivo no se anula                                 | `200`                                       |

- **Estados:** `ACTIVE`, `SETTLED` (al cobrar todo) y `CANCELLED`; solo `ACTIVE` transiciona. Un cobro que excede lo pendiente, o sobre una deuda terminal, responde `409`; sin cuenta de cobro resoluble, `422`.
- **Compra a plazos:** la parte se reparte en cuotas exactas (`1000/3` son `334, 333, 333`); `adelantar` y el cargo automático (incluida la primera mensualidad al registrar la compra) las vuelven exigibles y `cancelar` la anula informando `collectedBeforeCancelInCents`.
- **Préstamo de efectivo (`CASH_LOAN`):** la salida es un `EXPENSE` sin categoría desde una cuenta `DEBIT` o `CASH` propia con saldo suficiente (`422` con tarjeta, `409` sin saldo); cada cobro es una devolución. No cuenta como gasto ni altera `netInCents`; `netCashInCents` refleja la caja real.
- **Integridad:** el movimiento enlazado no se borra ni se edita en tipo, cuenta o monto por debajo de lo adeudado; el `INCOME` de un cobro y la salida de un préstamo no se tocan; un contacto con deudas abiertas no se archiva ni cambia de correo y con deudas en su historial no se borra; un acreedor no se borra.
- **Concurrencia:** el bloqueo es compra, cuentas por id ascendente y deuda; la misma `Idempotency-Key` produce un solo efecto. Límites: 500 deudas abiertas y 200 cobros por deuda.
- **Eventos y reportes:** los eventos `personal_debt.*` son personales y no llevan el concepto; los reportes añaden `reimbursementsInCents`, `cashLoansInCents`, `loanRepaymentsInCents`, `netCashInCents` y `receivable*`.

### Deudas del hogar

Un miembro marca un gasto del hogar como deuda de otro miembro concreto, sin repartirlo entre todos, bajo `/api/v1/deudas-hogar` (sin alias en inglés). La deuda suma al saldo cruzado entre acreedor (quien pagó) y deudor, así que `/grupos/:id/balance`, `/balances`, `/deudas` y el reporte de balance la reflejan neteada con el resto de deudas del par. El gasto de origen no se modifica y cuenta íntegro para su pagador en los reportes.

| Método y ruta                             | Efecto                                                                             | Respuesta                                   |
| ----------------------------------------- | ---------------------------------------------------------------------------------- | ------------------------------------------- |
| `POST /deudas-hogar`                      | Crea la deuda con un gasto nuevo (`NEW_EXPENSE`) o sobre uno existente (`EXPENSE`) | `201`, `200` si repite la `Idempotency-Key` |
| `GET /deudas-hogar?grupo=`                | Lista las deudas visibles con `estado`, `rol`, `deudorId`, `acreedorId`, `gastoId` | `200`                                       |
| `GET /deudas-hogar/resumen?grupo=`        | Lo que me deben y lo que debo, por persona                                         | `200`                                       |
| `GET /deudas-hogar/:id`                   | Detalle de una deuda visible                                                       | `200`                                       |
| `GET /deudas-hogar/:id/cobros`            | Cobros, el más reciente primero                                                    | `200`                                       |
| `POST /deudas-hogar/:id/cobros`           | Cobro parcial o total del acreedor; liquida la deuda al llegar a cero              | `201`, `200` si repite la `Idempotency-Key` |
| `POST /deudas-hogar/:id/disputar`         | El deudor disputa con un motivo (`ACTIVE` pasa a `DISPUTED`)                       | `200`                                       |
| `POST /deudas-hogar/:id/retirar-disputa`  | El deudor retira la disputa (`DISPUTED` pasa a `ACTIVE`)                           | `200`                                       |
| `POST /deudas-hogar/:id/resolver-disputa` | El acreedor o un gestor mantiene (`KEEP`) o cancela (`CANCEL`) la deuda            | `200`                                       |
| `POST /deudas-hogar/:id/anular`           | El acreedor o un gestor anula una deuda sin cobros                                 | `200`                                       |

- **Privacidad:** solo ven una deuda su acreedor, su deudor y los gestores del hogar (administrador global y administrador del hogar). Quien pertenece a algún hogar y no la ve, o cita un id inexistente, mal formado o de otro hogar, recibe el mismo `404 not_found`; quien no pertenece a ningún hogar recibe `403`. Los listados solo devuelven las visibles, `ExpenseDto.debts` solo las muestra a esas mismas personas y ninguna respuesta se cachea.
- **Estados:** `ACTIVE`, `DISPUTED`, `SETTLED` y `CANCELLED`; los dos últimos son terminales. Disputar no mueve el saldo cruzado y bloquea los cobros; `KEEP` devuelve la deuda a `ACTIVE` y el deudor ya no puede disputar de nuevo; `CANCEL` y `anular` revierten todo el monto y exigen cero cobros.
- **Capacidad:** una deuda no supera el gasto menos las participaciones ajenas al pagador y las demás deudas no anuladas; una persona tiene una sola deuda por gasto.
- **Integridad:** no se borra un gasto con deudas (salvo anuladas), no se baja su monto ni se reparte de modo que queden sin respaldo; no se quita a un miembro con deudas abiertas ni se borra un hogar con deudas abiertas ni un usuario con deudas.
- **Concurrencia e idempotencia:** el bloqueo es hogar, gasto y deuda; `Idempotency-Key` (8 a 64 caracteres) en alta y cobro produce un solo efecto. Límites: 200 deudas abiertas por hogar, 100 por acreedor y 100 cobros por deuda.
- **Eventos y avisos:** los eventos `household_debt.*` son personales (los ve solo quien los realizó) y no llevan concepto, notas ni motivo; cada hecho avisa a la contraparte con `HOUSEHOLD_DEBT_*` y `householdDebtId`, sin datos privados. Tiempo real solo publica `balance.changed`.
- **Persistencia:** la migración reversible `create-household-debts` crea `deudas_hogar` y `cobros_deuda_hogar`, amplía `notificaciones` (`deuda_hogar_id`, `clave_origen`) y los `CHECK` de `eventos_dominio` y `audit_logs`.

### Compras a plazos (MSI)

Las compras a plazos cuelgan de `/api/v1/compras-plazos` y siguen las reglas de los recursos personales: pertenecen al dueño de la tarjeta, un recurso ajeno, inexistente o con id mal formado responde el mismo `404 not_found` (también al administrador global), el rol global `READER` recibe `403 forbidden` al escribir y toda respuesta lleva `Cache-Control: no-store`. Las compras no se comparten con el hogar y no hay alias en inglés salvo la cancelación existente.

| Método y ruta                                    | Cuerpo                                                                                                                | Respuesta                                                      |
| ------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| `POST /compras-plazos`                           | `accountId`, `description`, `totalAmountInCents`, `totalInstallments`, `monthlyPaymentInCents`, `postedDate` opcional | `201` con la compra                                            |
| `POST /compras-plazos/simular`                   | el mismo cuerpo del alta                                                                                              | `200` lo que haría el alta, sin escribir                       |
| `PUT /compras-plazos/:id/fecha-asiento`          | `{ "postedDate": "YYYY-MM-DD" \| null }`                                                                              | `200` `{ purchase, changes, warnings, balanceInFavorInCents }` |
| `POST /compras-plazos/:id/fecha-asiento/simular` | el mismo cuerpo                                                                                                       | `200` la misma respuesta, sin escribir                         |
| `GET /compras-plazos`                            | `cuenta` (obligatoria), `activa`, `page`, `limit`, `sortBy`, `order` en la consulta                                   | `200` `{ data, page, limit, total, totalPages }`               |
| `GET /compras-plazos/:id`                        | ninguno                                                                                                               | `200` con contadores y deuda restante                          |
| `POST /compras-plazos/:id/pagar`                 | `{}` o ausente                                                                                                        | `409` `conflict` (obsoleta, sin efectos)                       |
| `POST /compras-plazos/:id/adelantar`             | exactamente una clave: `count` (1 a 120) o `amountInCents` (entero >= 1)                                              | `200` `{ purchase, movement }`                                 |
| `POST /compras-plazos/:id/cancelar`              | `{}` o ausente                                                                                                        | `200` con la compra cancelada                                  |

- **Alta:** la tarjeta debe ser propia y de tipo `CREDIT`; una cuenta ajena, inexistente o de otro tipo responde `422` (igual para ajena e inexistente, también al administrador global). `totalInstallments` va de 1 a 120 y `monthlyPaymentInCents` debe ser exactamente `ceil(totalAmountInCents / totalInstallments)` (`400` con el error en `monthlyPaymentInCents` si no): por el redondeo, la deuda inicial puede exceder el total en menos de `totalInstallments` centavos (10000 en 3 mensualidades da 3334 x 3 = 10002). El alta reserva el crédito por la deuda total (`installmentReservedInCents` de la tarjeta) y, si no cabe en el disponible, responde `409` sin escribir nada. **En una tarjeta con `cutOffDay` carga en la misma transacción la primera mensualidad**, fechada hoy: responde `paidInstallments = 1`, sube el saldo en ese importe y deja en `nextChargeDate` la apertura del ciclo siguiente; con una sola mensualidad la compra nace `SETTLED`. Sin `cutOffDay` no mueve el saldo ni crea movimientos y agenda el primer cargo en `nextChargeDate`.
- **Fecha de asiento:** `postedDate` es opcional (30 días antes a 30 después del día de alta; `400` fuera de rango) y solo para tarjetas con `cutOffDay` (`422` al registrar, `409` al editar). La mensualidad 1 se fecha en ella y cada siguiente al abrir el ciclo posterior; una fecha pasada carga al registrar todas las vencidas y una futura no carga nada hasta ese día. Al cambiarla con `PUT .../fecha-asiento` las mensualidades ya generadas cambian de fecha, las que quedan en el futuro se deshacen (vuelven a reservado, sin reembolso) y las que faltaban se cargan, sin cambiar la suma de saldo y reserva. No se admite en compras canceladas o con adelanto (`409`); una liquidada solo por cargos sí. `warnings` avisa (`CLOSED_STATEMENT_CHANGED`, `PAID_STATEMENT_CHANGED`) cuando un cargo entra o sale de un ciclo cerrado o pagado. Las rutas `simular` devuelven lo mismo sin escribir.
- **Cargo automático:** cada mensualidad se carga sola al abrir el ciclo de la tarjeta como un movimiento `EXPENSE` con la fecha de apertura y `installmentNumber`, pasándola de la reserva al saldo (el disponible no cambia y el cargo nunca falla por límite). Ver «Cargo automático de mensualidades».
- **Adelantar:** `adelantar` cubre las últimas `count` mensualidades del plan: crea un movimiento `EXPENSE`, lo pasa de la reserva al saldo, sube `advancedInstallments` y devuelve la compra junto al movimiento. La mensualidad del ciclo ya cargada no es adelantable. `pagar` se retiró: no escribe nada y responde `409` (con `details[0].field = "installmentPurchase"` si la compra está activa) hasta que la ruta se elimine. Al quedar sin mensualidades la compra pasa a `status = SETTLED` y `active = false`. La deuda restante coincide con `installmentDebtInCents` de `GET /reportes/balance`.
- **Adelanto por monto libre:** `{ "amountInCents": X }` aplica el monto desde el final del plan: con `m` la mensualidad, `r` las restantes y `p` el abono parcial ya aplicado a la última, `k = floor((X + p) / m)` mensualidades completas se quitan del final (`advancedInstallments += k`) y `p' = (X + p) mod m` queda como `partialPaidInCents`, el abono a la nueva última mensualidad. La mensualidad vigente nunca baja y `nextChargeDate` no cambia. Se crea un `EXPENSE` `Prepayment: <descripción>` por `X`, que pasa de la reserva al saldo (el crédito disponible no cambia). El máximo adelantable es `(r - 1) * m - p`: un monto mayor, o cualquier monto con una sola mensualidad restante, responde `409` sin escribir nada (para liquidar todo se usa `count` igual a las restantes). Ejemplo: 3000 a 10 meses (`m = 300`) con `{ "amountInCents": 2600 }` deja 8 mensualidades adelantadas y un abono de 200, es decir `remainingInstallments = 2`, `remainingDebtInCents = 400` y dos cargos por venir de 300 y de 100. Cuando solo queda la última con abono, `nextChargeAmountInCents` es `m - p`: el cargo automático y `pagar` cobran esa cifra y liquidan la compra. `adelantar` por `count` con abono cuesta `m * count - p` y deja `p = 0`; no hay abonos parciales a la mensualidad vigente, `pagar` sigue cobrando la mensualidad completa una vez por ciclo. La compra y los elementos de `pendingInstallments` ganan `partialPaidInCents` y `nextChargeAmountInCents`; `remainingDebtInCents = m * r - p`.
- **Reglas de estado (`409 conflict`):** `count` mayor que las mensualidades pendientes, monto mayor que el máximo adelantable, compra cancelada o liquidada, cualquier `pagar` sobre una compra propia y un alta que excede el crédito disponible; en todos los casos cuenta, compra, movimientos y eventos quedan intactos. `count` en 0, decimal, cadena, negativo o ausente, `amountInCents` en 0, decimal o negativo, y un cuerpo con ambas claves, ninguna o claves extra son `400`.
- **Cancelar:** `POST /compras-plazos/:id/cancelar` y `POST /installment-purchases/:id/cancel` comparten controlador: liberan la reserva y, si hubo mensualidades cargadas o adelantadas, abonan su importe (mensualidades completas más el abono parcial de un adelanto por monto) con un único movimiento `INCOME` «Reembolso: <descripción>» (un reembolso mayor que la deuda deja saldo a favor). **No borran ni editan los cargos hechos.** El reembolso no es un ingreso real del usuario: es el abono que anula lo cargado. Responden `409` si ya estaba cancelada o liquidada.
- **Concurrencia:** el cargo automático, adelantar y cancelar bloquean primero la compra y después su cuenta; el alta bloquea solo la cuenta (la reserva y el límite se comprueban bajo ese bloqueo), así que altas simultáneas con crédito para una sola dan un `201` y el resto `409`, y alta y borrado de la misma tarjeta nunca dan `5xx` (gana el borrado y el alta recibe `422`, o gana el alta y el borrado recibe `409`). El índice único `(compra, installmentNumber)` impide que dos barridos carguen la misma mensualidad.
- **Tiempo real y auditoría:** alta, adelanto, cargo y cancelación emiten `installment_purchase.created|advanced|charged|cancelled|rescheduled` dentro de la transacción y el dueño recibe `installment.created|advanced|charged|cancelled|rescheduled` por WebSocket (`installment.charged` solo con el worker embebido); ningún otro usuario ni miembro de su hogar los recibe.

### Cargo automático de mensualidades

Cada compra activa guarda `chargeDay` y `nextChargeDate`. En una tarjeta con `cutOffDay` el cargo cae al abrir cada ciclo: con `cutOffDayPurchaseCycle = NEXT` (por defecto) la apertura es el día del corte y con `CLOSING` el día siguiente, con el ajuste de los días 29 a 31. La primera mensualidad se carga al registrar la compra; con `CLOSING`, una compra hecha el día del corte pertenece al ciclo que cierra ese día y la segunda se carga al día siguiente. Sin `cutOffDay` el calendario sigue siendo mensual desde el día de la compra, con el primer cargo un mes después. `cutOffDayPurchaseCycle` se envía en el alta y la edición de la cuenta y es un dato que el usuario confirma con su banco.

- **Barrido:** cada `INSTALLMENTS_CHARGE_SCAN_INTERVAL_MS` el worker (embebido o independiente) lee por lotes de `INSTALLMENTS_CHARGE_SCAN_BATCH` las compras activas con `nextChargeDate <= hoy` (fecha civil `America/Mexico_City`) y encola `installment.charge` con `{ purchaseId, installmentNumber }` y `jobId = charge-<compra>-<n>-<día>`. El handler relee todo bajo el bloqueo compra -> cuenta y descarta (`ack`) lo que ya no aplica (compra cancelada o liquidada, tarjeta borrada, número que ya no corresponde); si el worker estuvo caído, carga las mensualidades vencidas en orden, cada una con su fecha de apertura. Un fallo de cola o base no afecta a las rutas HTTP y el siguiente barrido reintenta.
- **Migración y datos previos:** `installments-auto-charge` agrega la reserva, el ciclo, el calendario y `movements.installment_number` con los índices parciales `uq_movements_installment_number` (único por compra y número) e `ix_installment_purchases_next_charge`; rellena la reserva de cada tarjeta con la deuda restante de sus compras activas y deja `next_charge_date` en `NULL` para las compras anteriores: el primer barrido las inicializa **sin cobrar** mensualidades atrasadas: en una tarjeta con corte, en la apertura del ciclo en curso (carga esa mensualidad en el mismo barrido) y, sin corte, en el primer día de cargo posterior a hoy. Su `down` es reversible, pero elimina los cargos automáticos y sus eventos de auditoría, y **falla** si tras el `up` alguna tarjeta quedó con saldo mayor que su límite (lo puede producir un cargo vencido, caso D9) porque restaura `ck_accounts_credit_used`: antes de revertir, localiza esas tarjetas (`balance_cents > credit_limit_cents` con `type = 'CREDIT'`) y salda o ajusta el saldo o el límite. Se retira el `CHECK` `ck_accounts_credit_used`: el límite se hace cumplir en la aplicación para que un cargo vencido nunca falle.
- **Migración al cargo por apertura:** `installments-cycle-start` agrega `movements.billed_at_cut_off`, marca con ella los movimientos ligados a compras que ya existían (conservan fecha, importe y el ciclo en que contaban) y adelanta `next_charge_date` de las compras activas de tarjetas con corte a la apertura equivalente; el primer barrido carga una sola vez la mensualidad del ciclo en curso a las que faltaba. Su `down` devuelve el calendario a la fecha de corte y elimina la columna; no conviene volver a aplicar el `up` después sin revisar los datos, porque marcaría como históricos los cargos hechos al abrir el ciclo.
- **Reportes:** `GET /reportes/mensual` cuenta cada cargo automático como `EXPENSE` en el mes de su fecha de cargo y el reembolso como `INCOME` en el mes de la cancelación; `GET /reportes/balance` calcula el crédito usado con `max(saldo, 0)`, el saldo a favor aparte y la utilización con `(usado + reserva) / límite`.
- **Operación manual:** `npm run installments:charge` ejecuta un barrido e imprime `{"found":1,"enqueued":1,"duplicates":0,"failed":0}`; mismas reglas de salida que `notifications:cutoffs`. En el contenedor: `docker compose --env-file .env -f docker-compose.yml exec worker node dist/infrastructure/notifications/cli/installment-charges.js`.
- **Límites:** un worker independiente no publica `installment.charged` por WebSocket (el bus de eventos del servidor está en otro proceso); el evento y la auditoría sí se guardan. El adelanto por monto libre no existe.

### Gastos: folio y alias `/expenses`

Cada gasto lleva un `folio` legible `GAS-NNNNNN` (seis dígitos como mínimo), **consecutivo por hogar y sin huecos**: la numeración arranca en `GAS-000001` en cada hogar, el siguiente número sale de `MAX(folio) + 1` sobre todas las filas del hogar (incluidas las eliminadas) bajo el candado del hogar, un alta que falla no consume número y borrar un gasto no devuelve el suyo. El folio es inmutable y se asigna dentro de la misma transacción que el gasto; la migración `AddExpenseFolio` rellena los gastos existentes por orden de creación y añade el índice único `ux_gastos_grupo_folio (grupo_id, folio)`.

`/expenses` es un alias completo de `/gastos` (mismos manejadores, esquemas, permisos y códigos; `/expenses/split` equivale a `/gastos/repartir`) y ambos comparten la serie de folios. `409` en gastos significa una colisión de folio o un estado incompatible vigente, nunca un contenido repetido: dos gastos iguales son dos gastos y no hay `Idempotency-Key`.

### Códigos de respuesta

- `201` al crear (con el recurso completo), `200` al leer y editar, `204` sin cuerpo al borrar.
- `400`: cuerpo mal formado o que no cumple el esquema estricto (claves desconocidas, tipos, longitudes, `amountInCents` entero positivo, fechas ISO 8601 con zona).
- `400` también para una query inválida en los seis listados (hogares, categorías, usuarios, gastos, participaciones y liquidaciones): tipo, formato, rango, valor fuera de la lista blanca, clave desconocida, parámetro repetido o filtro obligatorio ausente.
- `422`: parámetros de ruta inválidos y reglas semánticas sobre un cuerpo válido (hogar, categoría, gasto o usuario inexistente o eliminado, participante que no es miembro, reparto que no suma el monto).
- `401` sin token válido; `403` sin permiso, sin pistas (pertenezca o no el recurso); `404` recurso inexistente, eliminado o `:id` que no es UUID (quien no pertenece al hogar recibe `403`); `405` con `Allow`; `409` por estado o dependientes.
- El orden es 401, 403 por rol de sistema, 400/422 de validación, pertenencia al hogar, 404 y reglas (409/422).
- `503 service_unavailable` (con `Retry-After: 1` si el pool de cómputo está saturado) y `504 gateway_timeout` cuando una tarea del pool agota su tiempo límite (ver «Reportes»).
- Los listados devuelven `{ data, page, limit, total, totalPages }` (ver «Búsqueda, orden y paginación»).

### Validación estricta de la entrada

Toda operación de `/api/v1` valida cuerpo y consulta con esquemas estrictos y responde `400 invalid_request` (nunca 500) ante:

- una propiedad de cuerpo no declarada, a cualquier nivel (`{ "field": "zzExtra", "message": "Unknown field." }`); esto incluye la asignación masiva (`role`, `ownerId`, `id`, `status`, `isAdmin`, `createdAt`... en una operación que no la declara);
- un tipo o formato incompatible o un campo obligatorio omitido (`Invalid type.`, `Required.`, `At least one field is required.` en las ediciones parciales);
- un cuerpo que no es un objeto JSON (arreglo, cadena, número, `null` o JSON inválido);
- un parámetro de consulta no declarado, repetido o anidado (`?page=1&page=2`, `?page[a]=1`), también en las operaciones que no tienen filtros (`GET /auth/me?x=1`, `DELETE /gastos/:id?x=1`).

Las respuestas llevan como máximo 20 `details` con nombres de campo recortados a 64 caracteres y nunca repiten los valores enviados. La guarda de consulta corre después de autenticar y autorizar: sin token sigue siendo `401` y sin permiso `403`. Excepciones: `GET /health` y `/api/docs*` (sondas y Swagger UI) ignoran los parámetros de consulta, y un `:id` que no es UUID sigue siendo `404`/`403`, no `400` (ver «Parámetros de ruta»). Las rutas de cuentas, movimientos y cancelación de compras a meses ya siguen la misma validación bajo `/api/v1`. Una prueba de contrato recorre el documento OpenAPI e inyecta clave extra, asignación masiva, tipo erróneo, cuerpo vacío o ausente y consulta desconocida en cada operación.

**Parámetros de ruta.** Los `:id`, `:accountId`, `:movementId`, `:usuarioId` e `:itemId` también pasan por esquemas Zod estrictos (`src/presentation/schemas/param-schemas.ts`, leídos con `routeParams`), pero **sin rechazar por formato**: un id mal formado, inexistente, ajeno o eliminado da la misma respuesta de siempre (404 uniforme en recursos personales; 403/404 de hogar según `authorizeInGroup`), sin eco del valor. El esquema devuelve el id con forma de UUID en minúsculas (`normalizeId` en `src/domain/identifiers.ts`, el único lugar con el patrón UUID), de modo que el dueño que pide su recurso con el id en mayúsculas o mixto recibe el mismo 200 en memoria y en PostgreSQL, y las claves de caché y los bloqueos no difieren por capitalización. El orden de comprobaciones no cambia: 401, permiso de rol, guarda de consulta, parámetros, caso de uso.

Ejemplo:

```bash
curl -s -X POST http://localhost:3000/api/v1/auth/register \
  -H 'content-type: application/json' \
  -d '{"email":"a@example.com","password":"abcdefg1","name":"Ana","role":"HOUSEHOLD_ADMIN"}'
# 400 {"error":{"code":"invalid_request","message":"...","details":[{"field":"role","message":"Unknown field."}]}}
```

### Control de acceso a objetos (BOLA/IDOR)

Ningún usuario accede o modifica recursos ajenos cambiando un id en la ruta, la consulta o el cuerpo. La autorización vive en los casos de uso (`src/application/`), no en los controladores, y se verifica de fuera con una matriz recurso x acción x actor.

| Familia                                                            | Recurso ajeno, inexistente o con `:id` mal formado | Administrador global                            |
| ------------------------------------------------------------------ | -------------------------------------------------- | ----------------------------------------------- |
| Hogares y todo lo que cuelga de ellos                              | `403` idéntico (sin `reason` ni pistas)            | acceso total; `404` si el recurso no existe     |
| Notificaciones (bandeja personal)                                  | `404` idéntico                                     | `404` sobre las ajenas (la bandeja es personal) |
| `GET\|PATCH /usuarios/:id`                                         | `403` idéntico (id ajeno, exista o no)             | acceso total; `404` si no existe                |
| Administración (`usuarios`, `audit-logs`, escritura de categorías) | `403`                                              | acceso total                                    |

- Orden de evaluación: `401` sin token válido, `403` por rol de sistema, `400`/`422` de validación, pertenencia al hogar (`403`), `404` y reglas (`409`/`422`). Un `400` por formato depende solo de lo enviado, nunca de que el recurso exista.
- Un recurso de otro hogar, un UUID inexistente y un valor que no es UUID en la ruta responden exactamente igual (estado, cuerpo, `Content-Length` y sin `X-Cache`). Esto vale también para un hogar eliminado visto por un ajeno.
- Los ids del cuerpo y de la consulta (`groupId`, `grupo`, `expenseId`, `paidBy`, `fromUserId`, `toUserId`, `userId`...) se autorizan contra el actor antes de evaluar cualquier otro id: un no miembro recibe `403`; un gestor que cita un usuario que no es miembro (de otro hogar o inexistente) recibe el mismo `422`; quien no gestiona y cita a otro como `paidBy` o `fromUserId` recibe `403` antes que `422`. Los filtros no amplían el alcance: `GET /eventos?agregadoId=` de un gasto ajeno devuelve `total: 0`.
- Una escritura denegada no crea, modifica ni elimina nada ni emite eventos ni notificaciones.
- Un método no declarado sobre una ruta responde `401` sin sesión y, con sesión, `405` con `Allow` salvo en `usuarios` y `audit-logs`, donde un no administrador recibe `403`; la respuesta nunca depende del id.
- El administrador global conserva el acceso a todos los hogares (decisión de roles); ser administrador de un hogar no da acceso a otro hogar, a `usuarios`, a `audit-logs` ni a la escritura de categorías.

Riesgo aceptado: `POST /grupohogares/:id/miembros` da de alta por id, así que quien administra un hogar obtiene `422` si el `userId` no existe y `201`/`409` si existe (permite sondear UUID de usuarios). Es inherente al alta por id, el UUID v4 no es enumerable y solo lo ve quien administra un hogar; un miembro, un lector o un ajeno reciben `403` exista o no el usuario. Una prueba fija este comportamiento para que un cambio sea consciente. El alta por `email` exige una cuenta con el correo confirmado y responde `422 member_not_addable` distinguiendo «sin cuenta» (`user_not_found`) de «sin confirmar» (`email_not_verified`): quien administra un hogar puede saber si un correo tiene cuenta, riesgo aceptado y acotado a 20 solicitudes por hora por persona y 60 por IP.

Rutas `/api` fuera de `/api/v1`: solo `GET /api/health` y `GET /api/movements/export`, públicas y sin recursos por id (`LEGACY_PUBLIC_ROUTES` en `tests/support/bola-matrix.ts`). Una prueba falla si aparece una ruta `/api` nueva fuera de la lista o si una de las dos pasa a exigir autenticación sin retirarse de ella; `/api/accounts…` e `/api/installment-purchases…` responden `404` (`tests/legacy-routes-retired.test.ts`).

Cuentas, movimientos y compras a meses son **personales**: pertenecen al usuario del token y no al hogar. Un recurso de otro usuario, uno inexistente, uno eliminado o un id mal formado (también en mayúsculas) responden el mismo `404 not_found`, también al administrador global; `GET /accounts` solo lista las cuentas propias. Las 11 filas `personal` de la matriz usan ese mismo `404` para todos los actores salvo el dueño; el rol global `READER` recibe `403` en toda escritura (permisos `RESOURCE_READ` y `RESOURCE_WRITE_OWN`) y esa regla se prueba aparte en `tests/personal-finance-auth.test.ts`.

Cómo ejecutar la matriz: `node --import tsx --test tests/bola-matrix.test.ts` (repositorios en memoria) y `npm run test:integration` con `REQUIRE_SERVICES=1` (incluye `tests/integration/bola-matrix.itest.ts` sobre PostgreSQL). Cómo añadir una ruta: una fila en `tests/support/bola-matrix.ts` (operación, familia, portadores de id, petición válida y estado esperado por actor); la prueba falla si una ruta del router o una operación del documento no tiene fila.

```bash
# 403: un usuario ajeno a un hogar real y a uno inexistente
curl -s -H "authorization: Bearer $TOKEN_AJENO" http://localhost:3000/api/v1/grupohogares/$ID_DE_OTRO_HOGAR
curl -s -H "authorization: Bearer $TOKEN_AJENO" http://localhost:3000/api/v1/grupohogares/00000000-0000-0000-0000-000000000000
# 401 sin token
curl -s http://localhost:3000/api/v1/grupohogares/00000000-0000-0000-0000-000000000000
```

### Búsqueda, orden y paginación

Los seis listados comparten `page`, `limit`, `sortBy` y `order`; gastos, participaciones, liquidaciones y categorías (`q`) añaden filtros, y el listado de presupuestos usa el mismo contrato. Cualquier parámetro inválido o desconocido responde `400 invalid_request` con `details` (campo y mensaje fijo, sin repetir el valor); `groupId` y `categoryId` ya no existen: los sustituyen `grupo` y `categoria`.

| Listado                                   | Filtros                                                                      | `sortBy` permitido                                     | Orden por defecto  |
| ----------------------------------------- | ---------------------------------------------------------------------------- | ------------------------------------------------------ | ------------------ |
| `GET /gastos`                             | `grupo` (UUID, obligatorio), `categoria` (UUID), `mes`, `from`, `to`         | `id`, `date`, `amountInCents`, `createdAt`             | `date` DESC        |
| `GET /liquidacionpagos`, `/liquidaciones` | `grupo` (UUID, obligatorio), `pendiente`, `status`, `fromUserId`, `toUserId` | `id`, `amountInCents`, `status`, `createdAt`           | `createdAt` ASC    |
| `GET /participaciongastos`                | `expenseId` (UUID, obligatorio)                                              | `id`, `amountInCents`, `createdAt`                     | `createdAt` ASC    |
| `GET /grupohogares`                       |                                                                              | `id`, `name`, `createdAt`, `updatedAt`                 | `createdAt` ASC    |
| `GET /categoriagastos`, `/categories`     | `q` (texto de 1 a 100 caracteres)                                            | `id`, `name`, `createdAt`                              | `createdAt` ASC    |
| `GET /presupuestos`, `/budgets`           | `grupo` (UUID, obligatorio), `categoria` (UUID), `mes`                       | `id`, `periodStart`, `limitAmountInCents`, `createdAt` | `periodStart` DESC |
| `GET /usuarios`                           |                                                                              | `createdAt`, `email`, `name`                           | `createdAt` DESC   |

- **Paginación:** `page` (1 a 10 000, por defecto 1) y `limit` (1 a 100, por defecto 20) son enteros decimales sin signo ni espacios. `total` cuenta los elementos que cumplen los filtros, `totalPages = ceil(total / limit)` (0 sin resultados) y una `page` posterior a la última responde `200` con `data: []`.
- **Orden:** `sortBy` solo admite la lista de cada listado y `order` solo `ASC`, `DESC`, `asc` o `desc`. El empate se resuelve por orden de inserción en la misma dirección, así que el resultado es determinista. El texto (`name`, `status`) se compara por punto de código, con distinción de mayúsculas y sin configuración regional (`COLLATE "C"` en PostgreSQL): `Zeta` va antes que `alfa` y `álamo` al final.
- **`mes`:** `AAAA-MM` (año 1970 a 2999) o un entero `1` a `12` (con o sin cero inicial) que usa el año en curso. Se evalúa en la zona de negocio `America/Mexico_City` (UTC-6 sin horario de verano desde 2022; las fechas anteriores usan las reglas históricas de la base de zonas IANA) como el intervalo `[inicio del mes, inicio del siguiente)` sobre la fecha del gasto. No se combina con `from` ni `to`; con ambos, `from` debe ser anterior a `to`.
- **`pendiente`:** `true` devuelve las liquidaciones `CALCULATED_PENDING`, `NOTIFIED` y `PAID_UNDER_REVIEW` (la deuda sigue viva) y `false` las `VERIFIED_SETTLED` y `CANCELLED`; solo acepta esas dos cadenas en minúscula y no se combina con `status`. Sin ninguno de los dos se devuelven todos los estados.
- **`q` de categorías:** subcadena del nombre sin distinguir mayúsculas de minúsculas y distinguiendo acentos (`alimentacion` no encuentra `Alimentación`); se recorta con `trim` y los comodines `%`, `_` y `\` valen como texto literal. Vacío, de más de 100 caracteres o repetido da `400`. `q` forma parte de la clave de caché del catálogo.
- **`mes` en presupuestos:** devuelve los presupuestos cuyo periodo se **solapa** con el mes (`periodStart < inicio del mes siguiente` y `periodEnd > inicio del mes`), no los que caen enteros dentro de él.
- **Alias:** `/api/v1/categories[/:id]` y `/api/v1/budgets` comparten manejadores, autorización y OpenAPI con `/categoriagastos` y `/presupuestos`; `/api/v1/liquidaciones` y `/api/v1/liquidaciones/:id` usan los mismos manejadores, la misma política de autorización y el mismo OpenAPI que `/liquidacionpagos`; lo creado por una ruta se lee por la otra.
- **Orden de validación:** 401, permiso global de lectura (`403`), query (`400`) y pertenencia al hogar (`403` si no es miembro, `404` si el hogar no existe o está eliminado). Por eso `grupo=1` con token responde `400` y `grupo=<UUID ajeno>` responde `403`.

Ejemplos: `GET /api/v1/gastos?grupo=<uuid>&categoria=<uuid>&mes=2026-11&sortBy=amountInCents&order=DESC&page=2&limit=10`, `GET /api/v1/liquidaciones?grupo=<uuid>&pendiente=true`.

### Presupuestos

`POST /api/v1/presupuestos` (alias `/api/v1/budgets`) fija el límite de gasto de una categoría para un periodo de un hogar. Cuerpo estricto: `groupId`, `categoryId` (UUID de una categoría del catálogo), `limitAmountInCents` (entero positivo), `periodStart` y `periodEnd` (ISO 8601 con zona; el periodo es semiabierto `[inicio, fin)`). Responde `201` con `{ id, groupId, categoryId, limitAmountInCents, periodStart, periodEnd, createdBy, createdAt }`.

- **Quién:** solo el administrador del hogar (o un `HOUSEHOLD_ADMIN` global) crea; cualquier miembro del hogar lo lee. `403` para Miembro y Lector del hogar y para quien no pertenece (sin revelar si el hogar existe); `404` solo para el administrador global ante un hogar inexistente.
- **Reglas de negocio** (en el caso de uso `CreateBudget`, dentro de una `UnitOfWork`): `422` si la categoría no existe, si `periodEnd <= periodStart` o si el periodo dura más de 366 días; `409` si el mismo hogar y categoría ya tienen un presupuesto que se solape con `[periodStart, periodEnd)`. Los periodos adyacentes (`fin` de uno = `inicio` del siguiente), otra categoría u otro hogar no chocan. Repetir el mismo cuerpo da `409`.
- **Concurrencia:** en PostgreSQL la alta toma un candado de asesoría de transacción (`pg_advisory_xact_lock`, clave derivada del hogar y la categoría) antes de comprobar el solape, de modo que dos altas simultáneas del mismo hogar y categoría se serializan: una da `201` y la otra `409`, sin `500` ni filas solapadas. En memoria la propia `UnitOfWork` serializa. Altas de otra categoría u otro hogar no se bloquean entre sí.
- **Listado:** `GET /api/v1/presupuestos?grupo=<uuid>` (ver «Búsqueda, orden y paginación»); cualquier rol del hogar lo lee, un hogar ajeno da `403`.
- **Borrado de categorías:** una categoría con presupuestos asociados no se borra (`409`; la clave foránea es `RESTRICT`).
- **Límites conocidos:** no hay `GET /presupuestos/:id`, `PATCH`, `DELETE` ni caché de presupuestos; el gasto consumido y su comparación con el límite salen de `GET /reportes/gasto-vs-presupuesto` (ver «Reportes»); no hay alertas de límite. Un hogar eliminado lógicamente deja sus presupuestos sin borrar (ya no son alcanzables por la API). La base no impone la exclusión de solape con una restricción: la garantiza el candado más la comprobación de aplicación.

```bash
curl -s -X POST http://localhost:3000/api/v1/presupuestos \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"groupId":"<uuid>","categoryId":"<uuid>","limitAmountInCents":500000,"periodStart":"2026-11-01T06:00:00Z","periodEnd":"2026-12-01T06:00:00Z"}'
curl -s -H "Authorization: Bearer $TOKEN" \
  "http://localhost:3000/api/v1/budgets?grupo=<uuid>&mes=2026-11&sortBy=limitAmountInCents&order=DESC&limit=10"
curl -s -H "Authorization: Bearer $TOKEN" "http://localhost:3000/api/v1/categories?q=ali&sortBy=name"
```

### Saldos cruzados por hogar

`GET /api/v1/grupos/:id/balance` devuelve `200 { data: [{ debtorId, creditorId, amountInCents }] }` con las deudas netas entre cada par de miembros del hogar, solo las distintas de 0 y siempre con `amountInCents > 0` (el deudor y el acreedor se derivan del signo). Orden: monto descendente y, en empate, `debtorId` y `creditorId`. Un hogar sin saldos devuelve `data: []`. La respuesta lleva `Cache-Control: no-store` y no pasa por la caché de lectura. Cualquier rol del hogar y el administrador global leen (`200`); sin token `401`; quien no pertenece al hogar (exista o no) `403`; hogar inexistente o eliminado `404` solo para miembros y administrador global; otros métodos `405` con `Allow: GET, HEAD`.

- **Cómo se mantiene:** la tabla `saldos_cruzados` guarda una fila por hogar y par no ordenado (`usuario_a_id < usuario_b_id`, comparación de UUID en minúsculas) con `monto_centavos` firmado: positivo, `a` debe a `b`; negativo, `b` debe a `a`; 0, saldado. Se actualiza de forma incremental en la **misma transacción** que crear, editar o borrar un gasto y que crear, editar o borrar una participación suelta; no se recalcula al leer. Si cualquier paso falla se revierten gasto, participaciones y saldos (en memoria y en PostgreSQL).
- **Regla de deuda:** en un gasto pagado por `P`, la participación de `U != P` por `m` centavos significa que `U` debe `m` a `P`. La participación del pagador y las de monto 0 no generan deuda; la parte sin asignar la absorbe el pagador. Editar el reparto revierte las participaciones previas y aplica las nuevas en una sola escritura; editar sin reparto no cambia saldos; borrar un gasto revierte sus participaciones activas.
- **Alcance:** el saldo incluye los gastos, las participaciones, los préstamos y sus abonos (ver «Préstamos entre miembros») y los pagos de `POST /api/v1/liquidaciones/saldar` (ver «Saldar una deuda»); **no** incluye el CRUD de liquidaciones (`/liquidacionpagos`, `/liquidaciones`), así que difiere de `CalculateGroupBalance`, que ignora los pagos de `saldar`.
- **Límites conocidos:** no hay saldos de gastos anteriores a la migración (no hay datos históricos que reparar). Un usuario con filas en `saldos_cruzados` (aunque estén en 0) no se puede borrar físicamente (clave foránea `RESTRICT`). Ver «Transacciones y concurrencia» para el bloqueo y el reintento.

#### Transacciones y concurrencia

- **Aislamiento:** `READ COMMITTED`. La consistencia entre peticiones concurrentes se obtiene con bloqueo de filas (`SELECT ... FOR UPDATE`) y no con `REPEATABLE READ` ni `SERIALIZABLE`.
- **Orden de bloqueo (contrato):** 1.º la fila del hogar en `grupos_hogar` (`ICrossBalanceRepository.lockGroup`), siempre como primera sentencia de la transacción; 2.º las filas de `saldos_cruzados` en orden ascendente `(usuario_a_id, usuario_b_id)` (`findPairsForUpdate` y `applyDeltas`). El hogar va primero porque las claves foráneas de gastos y participaciones toman `FOR KEY SHARE` sobre él: si dos transacciones insertan antes de pedir `FOR UPDATE`, ambas retienen `KEY SHARE` y se interbloquean. Dos operaciones del mismo hogar se serializan; las de hogares distintos no se bloquean entre sí.
- **Operaciones críticas:** crear, editar y borrar gasto, y crear, editar y borrar participación. Editar y borrar leen el recurso para conocer su hogar, lo bloquean y lo vuelven a leer bajo el bloqueo: si ya no existe responden como siempre (404) y no generan deltas.
- **Reintento:** `PostgresUnitOfWork` reintenta la operación completa, solo en la transacción más externa, cuando PostgreSQL aborta con `40001` o `40P01`: 3 intentos totales (`maxAttempts`), retroceso exponencial `10 ms * 2^(intento-1)` más un jitter de hasta 10 ms (`baseDelayMs`), configurables solo por constructor. Ningún otro error se reintenta.
- **Intentos agotados:** `TransactionRetriesExhaustedError` (subclase de `SerializationFailureError`, con `attempts` y `sqlState`) se responde `409 conflict` sin detalles internos; cada intento fallido se revierte por completo.
- **Memoria:** `MemoryUnitOfWork` ejecuta una transacción a la vez con snapshot y rollback; `lockGroup` es un no-op y no hay reintentos porque no hay conflictos.
- **Límites:** no hay `lock_timeout`, así que una transacción colgada retiene la cola de su hogar hasta que termine; el bloqueo por hogar serializa todas sus operaciones críticas (aceptable para hogares pequeños).
- **`saldar`:** autoriza al actor, toma el bloqueo del hogar (`lockForUpdate`, la misma fila que `lockGroup`), lee el par con `findPairsForUpdate`, valida y decrementa con `applyDeltas`, todo dentro de `unitOfWork.run`; reutiliza el reintento y el 409 sin código propio.

### Saldar una deuda

`POST /api/v1/liquidaciones/saldar` registra el pago de una deuda cruzada y la resta del saldo en la misma transacción. Cuerpo (igual al de `POST /liquidaciones`, sin campos extra): `{ groupId, fromUserId, toUserId, amountInCents, notes? }`, con `fromUserId` el deudor que paga y `amountInCents` entero positivo en centavos. Un pago parcial es válido (`amountInCents <= deuda`).

- **Respuesta `201`:** la liquidación creada (`id`, `groupId`, `fromUserId`, `toUserId`, `amountInCents`, `status`, `notes`, `paidAt`, `verifiedAt`, `createdAt`, `updatedAt`) más `remainingInCents`, la deuda que queda del pagador hacia el acreedor (`0` si quedó saldada). Lleva `Cache-Control: no-store`. La liquidación nace `VERIFIED_SETTLED` con `paidAt = verifiedAt` y es terminal en la máquina de estados (ver «Máquina de estados de las liquidaciones»): cualquier transición, `PATCH` o `DELETE` sobre ella responde `409`. Deja una entrada de historial `null -> VERIFIED_SETTLED` con el usuario autenticado como autor. `POST /liquidaciones` (el CRUD) no toca saldos al crear; el saldo baja cuando esa liquidación llega a `VERIFIED_SETTLED` por la máquina.
- **`409 conflict` (tres casos, mismo cuerpo):** sin saldo (no hay fila del par o la deuda va en sentido contrario), ya saldado (fila en 0) y exceso (monto mayor que la deuda actual). Tampoco se escribe nada si se agotan los reintentos por conflicto.
- **`422`:** `fromUserId = toUserId`, hogar citado en el cuerpo inexistente o eliminado (para miembros y administrador global; un no miembro recibe `403`), o `fromUserId`/`toUserId` que no son miembros.
- **`400`:** cuerpo inválido, incluido `{}` con token (`details` por campo). Con `{}` sin token responde `401`, que es lo que ve un cliente anónimo.
- **`401` / `403`:** sin token `401`; rol global lector, lector del hogar, no miembro y miembro que paga por otro `403`. El administrador del hogar y el administrador global pueden registrar el pago de cualquier miembro. Otros métodos `405` con `Allow: POST`.
- **Concurrencia:** reutiliza el orden de bloqueo de arriba (`lockGroup` primero, luego el par con `FOR UPDATE`). Dos pagos simultáneos que juntos exceden la deuda terminan en un `201` y un `409`; los que caben se aplican todos. Si falla el guardado de la liquidación, el saldo se revierte.

```bash
curl -s -X POST http://localhost:3000/api/v1/liquidaciones/saldar \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"groupId":"<uuid>","fromUserId":"<uuid>","toUserId":"<uuid>","amountInCents":4000}'
```

### Préstamos entre miembros

Un préstamo registra que un miembro del hogar (el prestamista) prestó dinero a otro (el prestatario). Las rutas viven solo bajo `/api/v1/prestamos` (sin alias en inglés: `/api/v1/loans` responde `404`), exigen token y no pasan por la caché de lectura (`Cache-Control: no-store`).

| Ruta                           | Efecto                                                                                            | Éxito |
| ------------------------------ | ------------------------------------------------------------------------------------------------- | :---: |
| `POST /prestamos`              | Registra un préstamo `ACTIVE` y suma la deuda al saldo cruzado del hogar                          | `201` |
| `GET /prestamos`               | Lista los préstamos de un hogar (`grupo` obligatorio; `estado`, `lenderId`, `borrowerId`)         | `200` |
| `GET /prestamos/:id`           | Detalle de un préstamo                                                                            | `200` |
| `POST /prestamos/:id/abonos`   | Registra un abono (pago parcial o total) del prestatario                                          | `201` |
| `GET /prestamos/:id/abonos`    | Lista los abonos del préstamo                                                                     | `200` |
| `POST /prestamos/:id/liquidar` | Registra un abono por todo el saldo restante y deja el préstamo en `PAID` (cuerpo ausente o `{}`) | `200` |

- **Registrar:** cuerpo estricto `{ groupId, lenderId, borrowerId, amountInCents, description }` (UUID, entero positivo en centavos y texto no vacío). Responde el préstamo `{ id, groupId, lenderId, borrowerId, amountInCents, remainingInCents, description, status, date, createdBy, settledAt, settledBy, createdAt, updatedAt }` con `status: "ACTIVE"` y `remainingInCents = amountInCents`. Pueden registrarlo el prestamista, el prestatario y los gestores (administrador del hogar y administrador global); `lenderId` y `borrowerId` deben ser miembros distintos del hogar (`422` en otro caso, también para un hogar inexistente o eliminado visto por un miembro o el administrador global). Lector del hogar, rol global lector y no miembros reciben `403`; `{}` y los campos desconocidos, `400`.
- **Abonar:** `POST /prestamos/:id/abonos` con `{ amountInCents }` (entero entre 1 y `Number.MAX_SAFE_INTEGER`) responde `201` con el abono `{ id, loanId, groupId, amountInCents, paidBy, remainingAfterInCents, createdAt }` más `remainingInCents` y `loanStatus` del préstamo resultante. Solo el prestatario o un gestor; el prestamista que no es gestor recibe `403`. Un monto mayor que el saldo restante o un préstamo ya `PAID` responden `409 conflict` sin escribir nada; un monto de 0, negativo, decimal, cadena, ausente o con campos extra, `400`. Si el abono deja el saldo en 0, el préstamo pasa a `PAID` con `settledAt` y `settledBy`.
- **Liquidar:** `POST /prestamos/:id/liquidar` es un abono por el remanente: solo el prestamista o un gestor; deja una fila en `abonos_prestamo` por el saldo que faltaba, pasa el préstamo a `PAID` y responde `200` con el préstamo. La segunda liquidación y un abono sobre un préstamo liquidado responden `409`. La suma de los abonos siempre iguala el monto prestado.
- **Efecto en el balance:** registrar suma `amountInCents` a lo que el prestatario debe al prestamista en `saldos_cruzados` (y por tanto en `GET /grupos/:id/balance`, `/balances`, `/deudas` y en los netos de `GET /reportes/balance`); cada abono y la liquidación restan su monto. Los préstamos y los gastos del mismo par se compensan en una sola fila. El préstamo, el abono, el delta y el evento se escriben en la misma transacción: si cualquier paso falla no queda nada.
- **Límite con `saldar`:** `POST /liquidaciones/saldar` reduce el saldo del par pero no conoce los préstamos; el saldo del préstamo no baja por ello. Si se salda parte de la deuda y luego se liquida el préstamo, la reversión es por el saldo del préstamo y no por la deuda neta actual, así que el par puede quedar a favor del prestatario por la diferencia (doble reducción). Para no duplicar, abona el préstamo en lugar de usar `saldar`.
- **Autorización y ocultación:** el orden es 401, 403 por rol de sistema, 400/422 de validación, pertenencia al hogar y reglas (409). Un préstamo ajeno, inexistente o con un `:id` mal formado responde el mismo `403` (el administrador global recibe `404` si no existe); los listados son por hogar y un no miembro recibe `403`.
- **Eventos:** `loan.registered`, `loan.payment_registered` (payload `paymentId`, `amountInCents`, `remainingInCents`) y `loan.liquidated` (payload `paymentId`, `amountInCents`); los tres alimentan la bitácora y emiten `balance.changed` por el canal de tiempo real.
- **Bajas protegidas:** un miembro con un préstamo `ACTIVE` (como prestamista o prestatario) no puede salir ni ser retirado del hogar y un hogar con préstamos `ACTIVE` no se borra: `409` con mensaje fijo; los préstamos `PAID` no retienen a nadie.
- **Concurrencia:** registrar, abonar y liquidar toman el bloqueo del hogar y releen el préstamo bajo él; dos abonos que juntos exceden el saldo terminan en un `201` y un `409`, y ocho liquidaciones simultáneas, en un `200` y siete `409`.

```bash
curl -s -X POST http://localhost:3000/api/v1/prestamos \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"groupId":"<uuid>","lenderId":"<uuid>","borrowerId":"<uuid>","amountInCents":10000,"description":"Renta"}'
curl -s -X POST http://localhost:3000/api/v1/prestamos/<uuid>/abonos \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d '{"amountInCents":4000}'
curl -s -X POST http://localhost:3000/api/v1/prestamos/<uuid>/liquidar -H "Authorization: Bearer $TOKEN"
```

### Inversiones del hogar

Una inversión es un activo del hogar: el administrador la crea, cada miembro aporta dinero de una cuenta personal propia y el administrador anota el rendimiento. Las rutas viven solo bajo `/api/v1/inversiones` (sin alias en inglés: `/api/v1/investments` responde `404`), exigen token y no pasan por la caché de lectura (`Cache-Control: no-store`).

| Ruta                                 | Efecto                                                                                                | Éxito |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------- | :---: |
| `POST /inversiones`                  | Crea una inversión `ACTIVE` del hogar (solo gestores)                                                 | `201` |
| `GET /inversiones`                   | Lista las inversiones de un hogar (`grupo` obligatorio; `estado`, `page`, `limit`, `sortBy`, `order`) | `200` |
| `GET /inversiones/:id`               | Detalle con `investedInCents` y `totalReturnInCents`                                                  | `200` |
| `POST /inversiones/:id/aportes`      | Registra un aporte propio y lo descuenta de una cuenta personal del aportante                         | `201` |
| `GET /inversiones/:id/aportes`       | Lista los aportes (`userId` filtra por aportante)                                                     | `200` |
| `POST /inversiones/:id/rendimientos` | Registra un rendimiento informativo con signo (solo gestores)                                         | `201` |
| `GET /inversiones/:id/rendimientos`  | Lista los rendimientos                                                                                | `200` |

- **Crear:** cuerpo estricto `{ groupId, name, expectedReturn? }` (`name` de 1 a 120 caracteres; `expectedReturn` es un porcentaje anual entre 0 y 1000 con a lo sumo 2 decimales, o `null`). Responde la inversión `{ id, groupId, name, expectedReturn, status, investedInCents, totalReturnInCents, date, createdBy, createdAt, updatedAt }`. Solo el administrador del hogar y el administrador global; el miembro sin ese rol, el lector, el rol global lector y quien no pertenece al hogar reciben `403`; un hogar inexistente o eliminado visto por un gestor, `422`; `{}` y los campos desconocidos, `400`.
- **Aportar:** `{ accountId, amountInCents }` con una cuenta propia y un monto entero positivo. El aportante es siempre el usuario del token y debe ser miembro del hogar con permiso de escritura (el administrador global que no es miembro y el lector reciben `403`). El monto se registra como un gasto de la cuenta (categoría `OTHER`, descripción «Aporte a inversión: <nombre>»), de modo que el saldo de la cuenta baja en el mismo paso. Una cuenta ajena o inexistente responde el mismo `422`; saldo insuficiente, límite de crédito excedido o inversión no `ACTIVE`, `409`. La respuesta `{ id, investmentId, groupId, userId, amountInCents, createdAt, investedInCents }` y los listados nunca incluyen la cuenta ni el movimiento, y tampoco los eventos, de modo que el hogar no puede inferir saldos personales.
- **Rendimiento:** `{ amountInCents, description? }` con un entero distinto de cero (positivo es ganancia y negativo, pérdida) que se acumula en `totalReturnInCents`. Es informativo: no mueve cuentas ni el saldo cruzado del hogar y no cambia `investedInCents`. Responde `{ id, investmentId, groupId, amountInCents, description, registeredBy, createdAt, totalReturnInCents }`. Una inversión no `ACTIVE` responde `409`.
- **Autorización y ocultación:** el orden es 401, 403 por rol de sistema, 400/422 de validación, pertenencia al hogar y reglas (409). Una inversión ajena, inexistente o con un `:id` mal formado responde el mismo `403` (el administrador global recibe `404` si no existe); los listados son por hogar y un no miembro recibe `403`.
- **Eventos:** `investment.created`, `investment.contribution_registered` (payload `contributionId`, `amountInCents`, `investedInCents`) e `investment.return_registered` (payload `returnId`, `amountInCents`, `totalReturnInCents`); alimentan la bitácora y no emiten mensajes por el canal de tiempo real.
- **Concurrencia:** aportar y registrar rendimiento toman el bloqueo del hogar, releen la inversión y después bloquean la cuenta (orden fijo: hogar y luego cuentas); diez aportes simultáneos suman exactamente y dos aportes sobre una cuenta con saldo para uno terminan en un `201` y un `409`.
- **Límites:** no hay edición, borrado ni liquidación por HTTP (`LIQUIDATED` solo existe en el dominio) ni valuación de mercado; el rendimiento esperado es un dato declarado y no se calcula nada con él.

```bash
curl -s -X POST http://localhost:3000/api/v1/inversiones \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"groupId":"<uuid>","name":"Fondo de retiro","expectedReturn":6.5}'
curl -s -X POST http://localhost:3000/api/v1/inversiones/<uuid>/aportes \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"accountId":"<uuid>","amountInCents":1200}'
curl -s -X POST http://localhost:3000/api/v1/inversiones/<uuid>/rendimientos \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d '{"amountInCents":300}'
```

### Listas de compras del grupo

Una lista de compras es una colección con nombre de un hogar: cualquier miembro que no sea lector la crea, agrega ítems y marca como comprado cada uno registrando lo que pagó. Las rutas viven solo bajo `/api/v1/listas-compras` (sin alias en inglés: `/api/v1/shopping-lists` responde `404`), exigen token y no pasan por la caché de lectura (`Cache-Control: no-store`).

| Ruta                                             | Efecto                                                                                           | Éxito |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------ | :---: |
| `POST /listas-compras`                           | Crea una lista `OPEN` del hogar                                                                  | `201` |
| `GET /listas-compras`                            | Lista las listas de un hogar (`grupo` obligatorio; `estado`, `page`, `limit`, `sortBy`, `order`) | `200` |
| `GET /listas-compras/:id`                        | Detalle con `itemCount`, `purchasedCount` y `spentInCents`                                       | `200` |
| `POST /listas-compras/:id/items`                 | Agrega un ítem pendiente a una lista abierta                                                     | `201` |
| `GET /listas-compras/:id/items`                  | Lista los ítems (`comprado` filtra; `sortBy` en `id`, `name`, `createdAt`, `purchasedAt`)        | `200` |
| `POST /listas-compras/:id/items/:itemId/comprar` | Marca el ítem como comprado con su precio total                                                  | `200` |

- **Crear:** cuerpo estricto `{ groupId, name }` (`name` de 1 a 120 caracteres tras recortar). Responde `{ id, groupId, name, status, createdBy, itemCount, purchasedCount, spentInCents, createdAt, updatedAt }`; el hogar citado que no existe responde `422`. Los agregados se calculan en una sola consulta por página y el orden por defecto del listado es `createdAt` descendente.
- **Agregar ítem:** `{ name, quantity?, estimatedPriceInCents? }` con `name` de 1 a 120 caracteres, `quantity` entero entre 1 y 9999 (1 por omisión) y `estimatedPriceInCents` entero positivo o `null`. Responde el ítem `{ id, listId, groupId, name, quantity, estimatedPriceInCents, status, addedBy, purchasedBy, purchasedPriceInCents, purchasedAt, createdAt, updatedAt }`. El `status` es derivado: `PENDING` mientras no hay compra y `PURCHASED` cuando existen comprador, precio y fecha (la base obliga a que los tres estén juntos o ausentes).
- **Comprar:** `{ priceInCents }`, entero entre 1 y `Number.MAX_SAFE_INTEGER`. Es el **total pagado por el ítem completo en centavos** (no por unidad) y es un registro informativo: no crea gasto ni movimiento, no toca cuentas, saldos cruzados, balances, deudas ni reportes. La compra es definitiva: una segunda compra del mismo ítem responde `409` y no sobrescribe precio ni comprador. Un `itemId` inexistente o de otra lista responde `404` una vez autorizada la lista.
- **Autorización y ocultación:** el orden es 401, 403 por rol de sistema, 400 de validación, pertenencia al hogar y reglas (409). Una lista ajena, inexistente o con un `:id` mal formado responde el mismo `403` (el administrador global recibe `404` si la lista no existe). Leen todos los roles del hogar y el administrador global; escriben el administrador del hogar, los miembros y el administrador global, y el lector recibe `403`.
- **Eventos:** `shopping_list.created`, `shopping_list.item_added` (payload `listId`, `itemId`) y `shopping_list.item_purchased` (payload `listId`, `itemId`, `priceInCents`) con el agregado `shopping_list`; alimentan la bitácora, no generan mensajes WebSocket y no afectan al resumen del hogar.
- **Concurrencia:** agregar y comprar toman el bloqueo del hogar y releen la lista y el ítem bajo él; dos compras simultáneas del mismo ítem dan exactamente un `200` y un `409`, y diez altas simultáneas producen diez ítems.
- **Límites:** no hay cierre ni cancelación de listas por HTTP (`PURCHASED` y `CANCELLED` existen en el dominio y rechazan ítems nuevos y compras con `409`), edición, borrado ni desmarcado; las listas no entran en el balance del hogar (un gasto puede enlazarlas con `shoppingListId`, ver «Mi parte del hogar»).

```bash
curl -s -X POST http://localhost:3000/api/v1/listas-compras \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"groupId":"<uuid>","name":"Súper de la semana"}'
curl -s -X POST http://localhost:3000/api/v1/listas-compras/<uuid>/items \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"name":"Leche","quantity":2,"estimatedPriceInCents":900}'
curl -s -X POST http://localhost:3000/api/v1/listas-compras/<uuid>/items/<uuid>/comprar \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d '{"priceInCents":1800}'
```

### Reparto de gastos, balances y deudas

Tres rutas nuevas bajo `/api/v1`, con nombres en español como el resto de la API (no hay alias en inglés):

| Ruta                       | Qué hace                                                                            |
| -------------------------- | ----------------------------------------------------------------------------------- |
| `POST /gastos/repartir`    | Calcula las participaciones y registra el gasto (`201`, igual que `POST /gastos`).  |
| `GET /grupos/:id/balances` | Neto en centavos de cada persona del hogar.                                         |
| `GET /grupos/:id/deudas`   | Plan mínimo de pagos que deja todos los netos en 0.                                 |
| `GET /grupos/:id/libreta`  | Gastos vigentes y préstamos del hogar, paginados (ver «Libreta y caché de vistas»). |

#### `POST /gastos/repartir`

Cuerpo estricto: `{ groupId, categoryId, description, notes?, amountInCents, date?, paidBy?, splitType, participants }`, con `participants` de 1 a 200 entradas sin `userId` repetidos. La forma de cada entrada depende de `splitType` y un campo ajeno al tipo responde `400`:

| `splitType`  | Entrada de `participants`                     | Peso de cada parte                            |
| ------------ | --------------------------------------------- | --------------------------------------------- |
| `equal`      | `{ userId }`                                  | 1                                             |
| `percentage` | `{ userId, basisPoints }` (entero 1-10000)    | `basisPoints`; la suma debe ser 10000 (100 %) |
| `shares`     | `{ userId, shares }` (entero 1-1000)          | `shares` (partes o proporciones)              |
| `exact`      | `{ userId, amountInCents }` (entero positivo) | sin redondeo; la suma debe igualar el monto   |

Los porcentajes van en puntos base enteros (33,33 % es `3333`) para no usar punto flotante. El pagador (`paidBy`, por defecto el usuario autenticado) no tiene que figurar en `participants`; si figura, su parte no genera deuda. Para que el pagador absorba una cuota hay que listarlo.

- **Método del mayor resto:** con total `T` y pesos enteros `w_i` de suma `W`, cada parte base es `floor(T * w_i / W)` y los `T - sum(base)` centavos sobrantes se reparten de uno en uno a las partes con mayor resto `(T * w_i) mod W`; en empate gana la primera en el orden del cuerpo. La suma es exactamente `T`, cada parte vale `base` o `base + 1` y ninguna es negativa (una parte puede ser 0 si el monto es menor que el número de participantes). El producto `T * w_i` se calcula con `BigInt`, porque puede superar `Number.MAX_SAFE_INTEGER`; no se usa punto flotante. Ejemplo: 100 centavos entre 3 en partes iguales dan `34, 33, 33`; 101 con `50 % / 30 % / 20 %` dan `51, 30, 20`; 10 con `shares` 2:1:1 dan `5, 3, 2` (los restos de las dos partes de 1 empatan y el centavo va a la primera de ellas).
- **Respuesta `201`:** el mismo `Expense` de `POST /gastos` con `participations` ya calculadas; no se devuelve ni se guarda el tipo de reparto, solo las participaciones en centavos. El gasto es indistinguible del creado con `POST /gastos` con ese `split`: mismos saldos cruzados, listados, errores e invalidación de la caché.
- **`400`:** cuerpo mal formado, `splitType` desconocido o ausente, duplicados, 0 o más de 200 participantes, pesos fuera de rango. **`422`:** porcentajes que no suman 10000, `exact` que no suma el monto, categoría inexistente, `paidBy` o participantes que no son miembros, hogar inexistente (para el administrador global). **`401`** sin token (antes de validar); **`403`** rol global lector (antes de validar), lector del hogar, no miembro (exista o no el hogar) y `paidBy` ajeno sin ser administrador del hogar (un no miembro con porcentajes inválidos recibe `403`, no `422`); **`409`** si se agotan los reintentos o hay una violación de unicidad o de clave foránea; otros métodos `405` con `Allow: POST`.
- **Atomicidad:** reutiliza `CreateExpenseForGroup`: gasto, participaciones y delta de `saldos_cruzados` van en una sola transacción con `lockGroup` primero (ver «Transacciones y concurrencia»). Si cualquier paso falla se revierte todo. Dos repartos del mismo hogar se serializan y suman sus deltas.

```bash
curl -s -X POST http://localhost:3000/api/v1/gastos/repartir \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"groupId":"<uuid>","categoryId":"<uuid>","description":"Cena","amountInCents":100,"splitType":"equal","participants":[{"userId":"<uuid>"},{"userId":"<uuid>"},{"userId":"<uuid>"}]}'
```

#### `GET /grupos/:id/balances` y `GET /grupos/:id/deudas`

- **`balances`:** `200 { data: [{ userId, netInCents }] }`. El neto de una persona es lo que le deben menos lo que debe, sumado sobre las filas de `saldos_cruzados` del hogar (positivo: acreedor; negativo: deudor). Incluye a todos los miembros (con 0 si no tienen saldo) y a quien tenga filas aunque ya no sea miembro, así que la suma de la lista es siempre 0. Orden: `netInCents` descendente y `userId` ascendente. Coincide en todo momento con las deudas de `GET /grupos/:id/balance` y refleja `saldar` y las ediciones y borrados de gastos y participaciones.
- **`deudas`:** `200 { data: [{ debtorId, creditorId, amountInCents }] }` con el resultado de `simplifyDebts` sobre esos netos: a lo sumo `n - 1` pagos para `n` personas con neto distinto de 0, todos con `amountInCents > 0`, nadie aparece como deudor y acreedor a la vez y aplicarlos deja todos los netos en 0. Orden: monto descendente, `debtorId`, `creditorId`. Sin deudas, `data: []`.
- **Códigos y caché:** `RESOURCE_READ`: sin token `401`; cualquier rol del hogar (lector incluido) y el administrador global `200`; no miembro (exista o no el hogar) `403`; hogar inexistente o eliminado `404` solo para miembros y administrador global; otros métodos `405` con `Allow: GET, HEAD`. Llevan `Cache-Control: no-store`; pasan por la caché de vistas del hogar (ver «Libreta y caché de vistas»).
- **Consistencia:** una lectura es una sola sentencia sobre `saldos_cruzados` (consistente en `READ COMMITTED`), sin `lockGroup` ni esperar a las escrituras; con escrituras concurrentes la suma de netos sigue siendo 0.
- **Fuente de los netos:** `saldos_cruzados`, la misma que `/balance`, y no `CalculateGroupBalance`: este último parte de gastos y préstamos e ignora los pagos de `saldar`, así que sus netos contradirían a `/balance` tras un pago. Se reutilizan su contrato `PersonNet` y la función `simplifyDebts`; `CalculateGroupBalance` queda intacto para el flujo heredado de la semana 5.
- **Límite del plan (informativo):** `deudas` es una consulta, no crea liquidaciones. Un pago del plan puede unir a dos personas sin una deuda directa entre ellas; `POST /liquidaciones/saldar` solo acepta pagos con una fila directa del par y responde `409` en otro caso. El pago por par sigue siendo `saldar`.
- **Verificación:** `tests/expense-split.test.ts` (casos y propiedades con semilla fija), `group-debts-use-cases.test.ts`, `split-expense-use-case.test.ts`, `split-expense.test.ts`, `debts-endpoints.test.ts`, `debts-concurrency.test.ts`, `openapi-debts.test.ts`, `status-code-matrix.test.ts`, `e3-1-debts-smoke.test.ts` y, contra PostgreSQL real, `tests/integration/debts-concurrency.itest.ts` más la paridad memoria/PostgreSQL de `entities-http-parity`.

### Mi parte del hogar

Vista personal de solo lectura que explica el neto de un miembro con los gastos, las deudas del hogar, los préstamos y las liquidaciones que lo forman. Vive bajo `/api/v1/grupos/:id/mi-parte` (sin alias en inglés), exige token y nunca se cachea (`Cache-Control: no-store`, sin `GroupViewCache` ni Redis).

| Ruta                               | Efecto                                                                                             | Éxito |
| ---------------------------------- | -------------------------------------------------------------------------------------------------- | :---: |
| `GET /grupos/:id/mi-parte`         | Neto, por persona, por origen y pagos pendientes del solicitante; no admite parámetros de consulta | `200` |
| `GET /grupos/:id/mi-parte/detalle` | Líneas de la parte con filtros y paginación                                                        | `200` |

- **Resumen:** `{ data: { groupId, userId, netInCents, iOweInCents, owedToMeInCents, counterparties, byOrigin, pendingPayments, reconciled, generatedAt } }`. `netInCents = owedToMeInCents - iOweInCents`, con el mismo signo que `/grupos/:id/balances` (positivo: me deben). `counterparties` lista `{ userId, netInCents }` por persona con neto distinto de cero (valor absoluto descendente, luego `userId`); `byOrigin` trae siempre las seis entradas `{ origin, owedToMeInCents, iOweInCents, netInCents, lineCount }`; `pendingPayments` es el plan de `/grupos/:id/deudas` filtrado por el solicitante (`role` `debtor` o `creditor`).
- **Detalle:** `{ data: MyShareLineDto[], page, limit, total, totalPages }`, de la línea más nueva a la más vieja con desempate fijo (`type`, `refId`, `counterpartyUserId`). Cada línea trae `type` (`expense`, `household_debt`, `household_debt_collection`, `loan`, `loan_payment` o `settlement`), `origin`, `refId`, `counterpartyUserId`, `direction` (`owed_to_me` o `i_owe`), `amountInCents` (siempre positivo), `description`, `date`, `status`, `categoryId`, `shoppingListId` y `shoppingListName`. Filtros combinables: `origin`, `type`, `counterpartyId`, `direction`, `from` y `to` (ISO con zona, `from` <= `to`), más `page` y `limit` como `/libreta`. La consulta se valida antes de autorizar y un parámetro inválido o desconocido responde `400`.
- **Orígenes:** un gasto es `SHOPPING_LIST` si tiene `shoppingListId`; si no, `UTILITY` si su categoría es `Servicios` (`c0000000-0000-4000-8000-000000000003`); si no, `EXPENSE`. Las deudas del hogar son `HOUSEHOLD_DEBT` (una línea por deuda no anulada; una anulada nunca tuvo cobros, así que no deja rastro), los préstamos `LOAN`, y los abonos de préstamo, los cobros de deudas y las liquidaciones verificadas (`VERIFIED_SETTLED`) son `PAYMENT` con el signo contrario al de lo que reducen.
- **Ejemplo numérico:** A, B y C. A paga una renta de 9000 entre los tres (A `owed_to_me` 3000 con B y 3000 con C); B paga una despensa de 4500 ligada a una lista (A `i_owe` 1500 a B, `SHOPPING_LIST`); C paga la luz de 3000 en Servicios con A en 1000 (A `i_owe` 1000 a C, `UTILITY`); A registra una deuda N50 de 2000 a C (`owed_to_me` 2000) y cobra 500 (`PAYMENT`, `i_owe` 500); B le presta 1000 a A (`LOAN`, `i_owe` 1000). Pares de A: B = +3000 - 1500 - 1000 = +500; C = +3000 - 1000 + 2000 - 500 = +3500. Neto 4000, igual a `/balances`; `byOrigin`: `EXPENSE` +6000, `SHOPPING_LIST` -1500, `UTILITY` -1000, `HOUSEHOLD_DEBT` +2000, `LOAN` -1000, `PAYMENT` -500 (suma 4000).
- **`reconciled`:** el neto por persona derivado de las líneas se compara con `saldos_cruzados` y, si una escritura concurrente los separa, se relee hasta tres veces. Si no cuadran, responde `200` con `reconciled: false` y registra `my_share_not_reconciled` (nunca `500`).
- **Privacidad y acceso:** solo es la parte del solicitante (no hay parámetro de usuario; un administrador del hogar ve la suya como cualquiera). Exige pertenecer al hogar: quien no pertenece, incluido el administrador global, recibe `403`; sin sesión, `401`; un hogar inexistente o borrado, `404` para el miembro. Nunca expone notas, conceptos ajenos ni motivos de disputa, ni las deudas entre otras dos personas.
- **Vínculo con las listas de compras y la categoría Servicios:** `POST` y `PATCH /gastos` aceptan `shoppingListId` (`null` al editar desvincula) y el gasto nuevo de `POST /deudas-hogar` (`NEW_EXPENSE`) acepta el mismo campo; la lista debe ser del mismo hogar o responde `422`. `ExpenseDto` lo devuelve (`null` si no hay vínculo). La migración reversible `add-expense-shopping-list` agrega `gastos.lista_compras_id` con llave foránea `RESTRICT` e índice parcial; los gastos previos quedan sin vínculo. El origen `UTILITY` depende de la categoría base `Servicios` por id.
- **Rendimiento (perfil `standard`, 5 dic 2026 en el equipo de la sección «Resultados», PostgreSQL 16.15, Node v26.13.1, p50/p95 sobre 40 llamadas sin concurrencia):** el hogar caliente (58 040 gastos vigentes, 20 000 liquidaciones) responde `/mi-parte` en 332 / 345 ms y `/mi-parte/detalle` en 337 / 348 ms para un miembro que pagó 6 000 gastos y participa en 17 141; un hogar promedio, en 33 / 35 ms. Sin filtro por usuario una lectura del hogar caliente costaba unos 1,4 s (246 000 filas leídas); los puertos `listInvolving` y `findForUserLines` la bajaron a 53 500 filas (19 384 gastos, 30 464 participaciones, 3 640 liquidaciones). El dataset no tiene saldos cruzados: se sembraron temporalmente los del miembro medido para medir la ruta que cuadra a la primera, y sin ellos se paga hasta tres lecturas.
- **Verificación:** `my-share-domain`, `my-share-lines`, `get-my-share`, `my-share-schemas`, `my-share-serializers`, `my-share`, `expense-shopping-list`, `expense-shopping-list-http` y `n54-my-share-smoke`; la invariante de cuadre con historias sembradas en `my-share-reconciliation.test.ts` y, contra PostgreSQL, `tests/integration/my-share-postgres.itest.ts`; el contrato de puertos de `entity-contract`; la matriz BOLA y `openapi-status-matrix`; y el flujo real de `tests/e2e/my-share-flow.e2e.ts`.

### Máquina de estados de las liquidaciones

Una liquidación (`LiquidacionPago`) pasa por cinco estados y la tabla de transiciones vive en el dominio (`src/domain/settlement-state-machine.ts`), que es la única que decide si un cambio es válido. Dentro de una liquidación, el **deudor** es `fromUserId` (quien paga), el **acreedor** es `toUserId` (quien recibe) y el **administrador** es quien tiene gestión en el hogar (`GROUP_ADMIN` o `HOUSEHOLD_ADMIN` global); el administrador puede ejecutar cualquier transición válida.

| De \ a               | `CALCULATED_PENDING`       | `NOTIFIED`       | `PAID_UNDER_REVIEW` | `VERIFIED_SETTLED` | `CANCELLED`      |
| -------------------- | -------------------------- | ---------------- | ------------------- | ------------------ | ---------------- |
| `CALCULATED_PENDING` | no                         | acreedor o admin | no                  | no                 | acreedor o admin |
| `NOTIFIED`           | no                         | no               | deudor o admin      | no                 | acreedor o admin |
| `PAID_UNDER_REVIEW`  | acreedor o admin (rechazo) | no               | no                  | acreedor o admin   | acreedor o admin |
| `VERIFIED_SETTLED`   | no                         | no               | no                  | no                 | no               |
| `CANCELLED`          | no                         | no               | no                  | no                 | no               |

"no" es una transición inválida: `409`, sin escribir nada (también repetir el estado actual y salir de `VERIFIED_SETTLED` o `CANCELLED`). Ninguna transición salta `NOTIFIED` ni `PAID_UNDER_REVIEW`. Fechas: `PAID_UNDER_REVIEW` fija `paidAt`; `VERIFIED_SETTLED` fija `verifiedAt` y conserva `paidAt`; el rechazo `PAID_UNDER_REVIEW -> CALCULATED_PENDING` pone ambas en `null`; `CANCELLED` conserva `paidAt` y deja `verifiedAt` en `null`.

- **Rutas (en `/liquidacionpagos` y en el alias `/liquidaciones`):** `PATCH /:id/calculada_pendiente`, `/:id/notificada`, `/:id/pagada_en_revision`, `/:id/verificada_liquidada` y `/:id/anulada`, más la transición general `PATCH /:id/estado` con cuerpo `{ estado, notes? }` (ver «Transición general»). Cuerpo opcional estricto `{ notes?: texto de 1 a 1000 caracteres | null }` (ausente o `{}` es válido); la nota va al historial, no a `notes` de la liquidación. Responden `200` con la liquidación y `Cache-Control: no-store`; otros métodos `405` con `Allow: PATCH`.
- **Transición general:** `PATCH /:id/estado` con cuerpo estricto `{ estado, notes? }` ejecuta la misma transición que la ruta específica, con el mismo caso de uso, autorización, códigos, historial, saldo y notificaciones; el cuerpo es obligatorio (`{}` o sin `estado` da `400`) y otros métodos dan `405` con `Allow: PATCH`. Con el `{ "estado": "CONFIRMADO" }` un token válido recibe `400` (el cuerpo se valida antes que el acceso), el rol lector `403` y sin token `401`; con un `estado` válido sobre el id `1` un miembro recibe `403` y el administrador global `404`. Además, `PATCH /:id` con un cuerpo que contiene la clave `estado` (uno de los cinco valores del enum, en mayúsculas y con `notes` opcional) hace lo mismo que la ruta específica. Sin `estado` sigue siendo la edición de `notes` y `amountInCents` (solo en `CALCULATED_PENDING`). Mezclar `estado` con campos de edición, usar `status` o un `estado` fuera del enum da `400`.
- **Códigos:** `401` sin token (antes de validar); `400` por cuerpo inválido (clave desconocida, tipo, nota vacía o de más de 1000 caracteres, `estado` fuera del enum); `403` para el rol global lector, quien no pertenece al hogar, el lector del hogar, un miembro que no es deudor ni acreedor ni administrador y un actor que no figura en la tabla para esa transición (el `403` se evalúa antes que el `409`); un id inexistente o mal formado da `403` y `404` al administrador global, y una liquidación eliminada `404` a los miembros; `409` por transición inválida o por deuda insuficiente al verificar. Estas rutas no emiten `422`.
- **Efecto en saldos:** al llegar a `VERIFIED_SETTLED` la transición reduce el saldo cruzado del par (`fromUserId` -> `toUserId`) en el monto de la liquidación, con la misma regla que `saldar` (`409` si no hay deuda o no alcanza, sin cambiar el estado). Las demás transiciones, incluida la anulación, no tocan saldos: el saldo baja exactamente una vez por liquidación, ya sea por `saldar` o por la máquina.
- **Historial:** `GET /:id/historial` devuelve `200 { data: [{ id, settlementId, fromStatus, toStatus, actorUserId, notes, createdAt }] }` en orden cronológico ascendente, sin paginar, con `Cache-Control: no-store` y `405` con `Allow: GET, HEAD` para otros métodos. Lo leen todos los miembros del hogar (también el lector) y el administrador global. Cada cambio de estado agrega una entrada en la misma transacción: crear por el CRUD deja `null -> CALCULATED_PENDING`, `saldar` deja `null -> VERIFIED_SETTLED` y cada transición deja `estado anterior -> estado nuevo` con el usuario autenticado como autor. Editar (`PATCH` sin `estado`) y borrar no escriben historial; el historial de una liquidación eliminada se conserva pero ya no se puede leer (`404`). Las liquidaciones anteriores a la migración muestran `data: []`.
- **Concurrencia:** la transición se ejecuta en una `unitOfWork.run`, toma `lockGroup` del hogar antes de escribir y relee la liquidación bajo el bloqueo; dos transiciones iguales simultáneas terminan en un `200` y un `409`, y dos verificaciones que exceden la deuda en un `200` y un `409`. Si falla el guardado de la liquidación o de la entrada, el saldo, la liquidación y el historial se revierten.
- **Borrado:** `DELETE` sigue permitido solo en `CALCULATED_PENDING` y `CANCELLED`.

La tabla `liquidacion_historial` (migración `create-settlement-history`) guarda `id`, `seq` (orden de inserción), `liquidacion_id`, `estado_anterior` (nulo solo en la creación), `estado_nuevo`, `actor_id`, `notas` y `creado_en`, con `CHECK` de estados válidos, cambio real y notas no vacías. El repositorio solo ofrece `append` y `findBySettlement`.

- **Límites conocidos:** un usuario que figura como autor de una entrada de historial no se puede borrar físicamente (clave foránea `RESTRICT`, igual que con `saldos_cruzados`); la memoria no comprueba esa clave, así que ahí `DELETE /usuarios/:id` solo se rechaza si el usuario aparece en cuentas, hogares, gastos, participaciones o liquidaciones. Tampoco hay relleno de historial para liquidaciones previas; la bitácora inmutable con IP es la sección «Bitácora de auditoría». Las notificaciones de cada cambio salen del historial (ver «Notificaciones»).

### Roles por hogar

El rol de sistema es la compuerta de la ruta (un Lector no escribe nada) y, además, el rol en el hogar debe permitir la acción. La pertenencia y el rol se releen de la base en cada petición. El administrador de sistema actúa como administrador de cualquier hogar.

| Acción dentro del hogar                                                                   | Lector (`READER`) | Miembro (`MEMBER`) | Administrador del hogar (`GROUP_ADMIN`) |
| ----------------------------------------------------------------------------------------- | :---------------: | :----------------: | :-------------------------------------: |
| Ver hogar, miembros, gastos, participaciones y liquidaciones                              |        sí         |         sí         |                   sí                    |
| Crear gastos, participaciones propias y liquidaciones como deudor                         |                   |         sí         |                   sí                    |
| Editar y borrar lo propio (gasto que pagó, su participación, liquidación donde es deudor) |                   |         sí         |                   sí                    |
| Editar y borrar lo ajeno; editar o borrar el hogar; gestionar miembros                    |                   |                    |                   sí                    |
| Indicar otro pagador al crear un gasto                                                    |                   |                    |                   sí                    |

Cualquier miembro puede abandonar el hogar si no es el último administrador y no tiene gastos pagados, participaciones, liquidaciones activos ni préstamos pendientes (`ACTIVE`).

Dentro del hogar, quien gestiona los préstamos es el administrador (o el global); el prestamista liquida y el prestatario abona (ver «Préstamos entre miembros»). El lector solo lee.

### Borrado lógico y físico

- Lógico (`deletedAt`, responde `204` y después `404`; desaparece de listados, balances, libro mayor y reportes): hogares, gastos, participaciones y liquidaciones. Borrar un gasto marca también sus participaciones; no hay otra cascada.
- Físico: categorías, usuarios y miembros. Responden `409` si tienen dependientes, aunque estén eliminados (categoría con gastos; usuario con cuentas, hogares, membresías, gastos, participaciones o liquidaciones; también el propio solicitante y el último administrador).
- Un hogar con gastos, liquidaciones o préstamos `ACTIVE` no se borra (`409`). Un hogar o gasto eliminado no admite hijos nuevos (`422`).
- Las liquidaciones solo se editan (`notes`, `amountInCents`) en `CALCULATED_PENDING` y solo se borran en `CALCULATED_PENDING` o `CANCELLED`; no cambian su `status`.

### Participaciones y parte implícita del pagador

`POST /gastos` y `PATCH /gastos/:id` con `split` exigen que el reparto sume exactamente el monto. Con `/participaciongastos` la suma de participaciones activas no puede superar el monto (`409`): lo no asignado es la parte implícita del pagador, que el balance, el libro mayor y el reporte mensual le descuentan para que los saldos de cada gasto sumen cero.

### Consistencia

Las comprobaciones de existencia, pertenencia y dependientes se hacen dentro de la misma `UnitOfWork` que la escritura, con el mismo resultado en memoria y en PostgreSQL. Bajo `READ COMMITTED` las comprobaciones previas a una escritura no bastan por sí solas; cada flujo que lee, decide y escribe toma antes el bloqueo de fila descrito en «Concurrencia y condiciones de carrera» y vuelve a leer bajo él.

### Concurrencia y condiciones de carrera

Dos peticiones simultáneas sobre el mismo saldo, la misma compra o el mismo hogar nunca producen un estado intermedio: una se aplica primero, la otra se evalúa sobre el resultado de la primera. Con PostgreSQL se logra con bloqueo pesimista de fila (`SELECT ... FOR UPDATE`) dentro de la transacción de `PostgresUnitOfWork`; se descartó el bloqueo optimista (columna de versión) porque obligaría a reintentar en la aplicación y devolvería `409` a ráfagas que son válidas en cualquier orden, como diez ingresos a la misma cuenta.

| Qué se protege                                                                                                   | Recurso bloqueado                             | Resultado de la petición que pierde                                                     |
| ---------------------------------------------------------------------------------------------------------------- | --------------------------------------------- | --------------------------------------------------------------------------------------- |
| Alta, edición y borrado de movimientos, transferencias, edición y borrado de cuentas                             | filas de `accounts` implicadas, por `id` asc. | `409` (saldo o límite de crédito) o `404` (ya borrado)                                  |
| Pago, adelanto y cancelación de compras a meses sin intereses                                                    | la compra y después su cuenta                 | `409` (sin cuotas, compra inactiva o ya cancelada)                                      |
| Gastos, repartos, participaciones, `saldar` y transiciones de liquidación                                        | el hogar y los pares de `saldos_cruzados`     | `409` o `404` según el estado vigente                                                   |
| Altas, bajas y cambios de rol de miembros; editar o borrar el hogar; crear, editar o borrar liquidaciones        | la fila del hogar, releyendo bajo el bloqueo  | `404` (hogar eliminado), `403`, `409` (duplicado, último administrador o hijos activos) |
| Claves únicas: correo, nombre de categoría, pertenencia, participación por gasto y usuario, presupuesto solapado | restricción única o candado de asesoría       | `409`                                                                                   |

- **Orden de bloqueo (contrato):** hogar y después los pares de `saldos_cruzados` en orden ascendente; compra y después sus cuentas; cuentas siempre por `id` ascendente (`IAccountRepository.findForUpdate` bloquea de una en una en ese orden); usuarios por `id`. Nunca en sentido inverso ni mezclando cadenas, así que dos transferencias opuestas (A a B y B a A) no se interbloquean. El reintento por `40001`/`40P01` queda como red de seguridad, no como camino normal.
- **Leer, verificar, bloquear, releer, decidir:** quien necesita saber qué bloquear lee primero sin bloqueo y comprueba que el actor pertenece al recurso (un ajeno recibe `403` sin tomar ningún bloqueo, así que no puede frenar ni medir un hogar ajeno); después bloquea, vuelve a leer y decide con el estado vigente. Lo leído antes del bloqueo nunca se escribe.
- **El hogar es el único mutex de sus operaciones:** altas de miembros, liquidaciones, gastos y borrado del hogar se serializan entre sí; hogares distintos no se bloquean. `IGroupRepository.lockForUpdate` y `lockGroup` bloquean la misma fila.
- **Unicidad natural en lugar de claves de idempotencia:** repetir una creación con una clave única da exactamente un `201` y `409` en el resto (alta de miembro con `INSERT` estricto, no `upsert`). Dos `POST` iguales de un recurso sin unicidad natural (dos gastos iguales, dos hogares con el mismo nombre) son dos recursos legítimos. No hay cabecera `Idempotency-Key`.
- **Qué significa un `409` bajo contención:** la petición perdió legítimamente (saldo insuficiente, estado ya cambiado, duplicado) o, solo como red de seguridad, agotó los reintentos de transacción. Nunca se devuelve cuando la operación habría sido válida en cualquier orden, ni `5xx` por contención. El cuerpo es el mismo de siempre y no revela SQL, restricciones ni valores.
- **Memoria:** `MemoryUnitOfWork` ejecuta una transacción a la vez; `findForUpdate`, `findByIdForUpdate` y `lockForUpdate` son lecturas simples o no-ops porque la exclusión la da esa cola. La batería de ráfagas es la misma que en PostgreSQL.
- **Límites conocidos:**
  - No hay `Idempotency-Key` ni folios de petición.
  - Los casos de uso de dominio sin ruta ni adaptador cableado quedan fuera; al cablearlos deben usar `findForUpdate`. Los préstamos, las inversiones y las listas de compras ya están cableados y toman el bloqueo del hogar antes de releer su fila (ver «Préstamos entre miembros», «Inversiones del hogar» y «Listas de compras del grupo»).
  - En memoria, una lectura fuera de transacción puede ver una escritura a medias (el almacén se muta antes de confirmar); PostgreSQL con `READ COMMITTED` no. No afecta a los invariantes de las escrituras.
  - No hay `lock_timeout`: una transacción colgada retiene su fila hasta terminar.
  - Las rutas de cuentas, movimientos y compras a meses se ejercitan bajo `/api/v1` (`v1Routes` en `tests/support/race-scenarios.ts`); los escenarios S20 a S23 cubren el folio de los gastos y el aislamiento entre usuarios, y S24 a S28 las compras a plazos (pagos simultáneos, límite de crédito, pagar con cancelar, movimientos manuales y alta con borrado), y el control S20 con los bloqueos degradados demuestra que la ráfaga detecta la carrera.
- **Cómo ejecutar las pruebas:** `node --import tsx --test tests/race-conditions.test.ts tests/race-lock-order.test.ts tests/race-composition.test.ts` (memoria) y, con PostgreSQL arriba, `REQUIRE_SERVICES=1 npm run test:integration` (incluye `tests/integration/race-conditions.itest.ts` con el control que degrada los bloqueos para demostrar que cada ráfaga detecta la carrera, y `tests/integration/race-locking.itest.ts`, que observa en `pg_stat_activity` la espera de la segunda transacción). `tests/e5-1-race-smoke.test.ts` lanza dos altas de hogar simultáneas contra la app en memoria.

### Registro estructurado (JSON)

Cada línea de log de la ruta HTTP es exactamente un objeto JSON con la cabecera `at` (ISO 8601 UTC), `level` (`debug`, `info`, `warn`, `error`) y `event` (`snake_case`), seguida de los campos del evento y, si se emitió mientras se atendía una petición, `requestId`. `error` sale por `console.error`, `warn` por `console.warn`, `info` por `console.info` y `debug` por `console.debug`; los campos `undefined` no aparecen. El código vive en `src/application/logging/` (`logger.ts`, `redact.ts`, `request-scope.ts`) y el middleware en `src/presentation/request-logging.ts`.

**Nivel.** `LOG_LEVEL` (`debug`, `info`, `warn`, `error` o `silent`; defecto `info`) descarta lo inferior; `silent` no emite nada. Cualquier otro valor (`INFO `, `verbose`, espacios) aborta el arranque con un mensaje que nombra solo `LOG_LEVEL`.

**Correlación.** Toda respuesta (2xx, 4xx, 5xx, 413, 429, 404, 405, preflight CORS y descargas) lleva `X-Request-Id`, expuesto a navegadores con `Access-Control-Expose-Headers`. Si la petición trae un `X-Request-Id` que cumple `^[A-Za-z0-9._-]{8,64}$` se devuelve igual; si no (otro formato, vacío o repetido) se descarta sin eco y se genera un UUID v4. Todas las líneas emitidas durante esa petición (la de petición, los errores, la seguridad y la revocación de tokens) llevan el mismo `requestId`, así que `grep <id>` en la salida reconstruye lo ocurrido; dos peticiones concurrentes nunca mezclan ids. El cuerpo de las respuestas no cambia.

**Catálogo de eventos.**

| Evento                         | Nivel                   | Cuándo y campos                                                                                                                                                                                                               |
| ------------------------------ | ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `http_request`                 | `info`, `warn`, `error` | Al terminar cada petición (`info` < 400, `warn` 4xx, `error` desde 500): `method`, `path` sin query, `status`, `durationMs`, `userId` con sesión, `route` (plantilla de Express) y `errorCode` (el `error.code` del envelope) |
| `http_error`                   | `error`                 | Respuesta 5xx: `status`, `errorName` (clase), `code` y `message` redactado y truncado a 200 caracteres; sin pila ni `cause`                                                                                                   |
| `access_denied`                | `info`                  | 403 por rol o pertenencia: `userId`, `role`, `method` y `route`                                                                                                                                                               |
| `role_changed`                 | `info`                  | Cambio de rol de usuario: `actorId`, `targetId`, `previousRole` y `newRole`                                                                                                                                                   |
| `token_revocation_unavailable` | `warn`                  | Redis no disponible al comprobar o revocar un token (`operation`, `reason`); una vez por episodio                                                                                                                             |
| `token_revocation_recovered`   | `warn`                  | Redis volvió y se restableció la comprobación                                                                                                                                                                                 |
| `security_audit_dropped`       | `error`                 | La bitácora de seguridad descartó entradas por el tope global                                                                                                                                                                 |
| `security_audit_write_failed`  | `error`                 | Falló la escritura de una entrada de seguridad (`action`, `outcome`, `reason`, `actorId`, `error`)                                                                                                                            |
| `log_failed`                   | `error`                 | El logger no pudo escribir una línea: solo `failedEvent` y `error` (el nombre de la excepción)                                                                                                                                |
| `server_started`               | `info`                  | Servidor escuchando: `driver`, `port`, `pid`                                                                                                                                                                                  |
| `server_stopping`              | `info`                  | Cierre ordenado iniciado (señal o fallo): `label`, `signal`, `pid`                                                                                                                                                            |
| `server_closed`                | `info`                  | El servidor HTTP terminó de cerrar: `pid`                                                                                                                                                                                     |
| `server_listen_failed`         | `error`                 | `listen` falló (p. ej. puerto ocupado): `error` redactado; sigue el cierre con código 1                                                                                                                                       |
| `server_startup_failed`        | `error`                 | El arranque abortó (configuración o base inalcanzable): `error` redactado; salida con código 1                                                                                                                                |
| `server_warning`               | `warn`                  | Aviso de arranque no fatal: `reason` (`jwt_dev_secret`, `jwt_weak_secret`); nunca el valor del secreto                                                                                                                        |
| `shutdown_step_failed`         | `error`                 | Un paso del cierre falló y el código de salida pasa a 1: `label`, `step`, `error`                                                                                                                                             |
| `embedded_worker_failed`       | `error`                 | Falló el worker embebido en el servidor: `error` redactado                                                                                                                                                                    |
| `worker_started`               | `info`                  | El worker independiente consume la cola: `queue`, `concurrency`, `pid`                                                                                                                                                        |
| `worker_refused`               | `error`                 | El worker se negó a arrancar: `reason` (`queue_driver_memory`, `persistence_driver_memory`) y `message` con la variable a corregir                                                                                            |
| `worker_startup_failed`        | `error`                 | El arranque del worker abortó: `error` redactado                                                                                                                                                                              |
| `domain_event_handler_failed`  | `error`                 | Un manejador del bus de eventos lanzó o rechazó: `type`, `rejected`                                                                                                                                                           |
| `after_commit_hook_failed`     | `error`                 | Un gancho posterior al commit falló; no cambia la respuesta ni revierte la transacción                                                                                                                                        |
| `transaction_retry`            | `warn`                  | Se reintenta una transacción serializable: `attempt`                                                                                                                                                                          |
| `rollback_failed`              | `error`                 | El rollback falló; sin la causa                                                                                                                                                                                               |
| `projection_failed`            | `error`                 | La proyección del hogar falló: `reason` (`undecodable_event`, `store_error`), `sequence`, `type`                                                                                                                              |
| `realtime_warning`             | `warn`                  | Entrega o publicación en tiempo real fallida: `what`, `type`                                                                                                                                                                  |
| `observer_failed`              | `error`                 | Un observador de liquidaciones lanzó: `name`, `error` (clase)                                                                                                                                                                 |
| `notification_enqueue_failed`  | `warn`                  | No se pudo encolar una notificación: `name`, `reason` redactado y `sweep` si vino de un barrido                                                                                                                               |
| `reconcile_swept`              | `info`                  | Un barrido de notificaciones encontró trabajo: `sweep`, `found`, `enqueued`, `duplicates`, `failed`                                                                                                                           |
| `reconcile_sweep_failed`       | `error`                 | Un barrido de notificaciones falló: `sweep`, `error` (clase)                                                                                                                                                                  |
| `redis_unavailable`            | `warn`                  | Redis dejó de responder (una vez por episodio): `code`; nunca la URL                                                                                                                                                          |
| `redis_recovered`              | `info`                  | Redis volvió                                                                                                                                                                                                                  |
| `cache_fallback`               | `warn`, `info`          | La caché pasó a memoria (`state: degraded`) o volvió a Redis (`recovered`)                                                                                                                                                    |
| `login_store_fallback`         | `warn`, `info`          | El contador de intentos de login pasó a memoria (`degraded`) o volvió a Redis (`recovered`)                                                                                                                                   |
| `queue_worker_warning`         | `warn`                  | Incidencia del worker de la cola: `what` (`job_failed`, `dead_letter_write_failed`, ...), `jobId`, `name`, `attempt`; nunca los datos del trabajo                                                                             |
| `queue_runtime_warning`        | `warn`, `info`          | La conexión de la cola cayó (`state: unavailable`, `code`) o volvió (`recovered`)                                                                                                                                             |
| `process_uncaught_exception`   | `error`                 | `uncaughtException`: `errorName` y `message` redactado (200 caracteres), sin pila; inicia el cierre con código 1                                                                                                              |
| `process_unhandled_rejection`  | `error`                 | `unhandledRejection`, mismos campos; un valor que no es `Error` da `errorName: "NonError"`                                                                                                                                    |
| `health_database_down`         | `warn`                  | El sondeo de `/api/v1/health` pasó de `up` a `down`; una vez por cambio                                                                                                                                                       |
| `health_database_recovered`    | `info`                  | El sondeo pasó de `down` a `up`                                                                                                                                                                                               |
| `my_share_not_reconciled`      | `warn`                  | `/mi-parte` no cuadró con los saldos cruzados tras tres lecturas: `groupId` y `userId`; la respuesta sigue siendo `200` con `reconciled: false`                                                                               |

Los nombres salen de la lista cerrada `LOG_EVENTS`; una llamada con un evento ajeno no compila.

**Redacción.** El logger redacta toda línea antes de escribirla, sin depender de quien llama. Por clave (sin distinguir mayúsculas ni `-`/`_`) pasan a `"[REDACTED]"` `authorization`, `cookie`, `set-cookie`, `password`, `token`, `jwt`, `secret`, `apiKey`, `credentials` y toda clave que termine en `token`, `secret`, `password`, `passwd` o `key` (la regla por sufijo sobre-redacta a propósito: `monkey` también se oculta). Por valor, en cualquier cadena, se sustituyen `Bearer ...`, `Basic ...`, JWT, URL con credenciales (`://usuario:clave@`) y correos. El recorrido llega a 6 niveles, tolera ciclos, `Error`, `BigInt` y getters que lanzan, trunca cada cadena a 500 caracteres y no muta el objeto original.

**Qué nunca se registra.** Cuerpos de petición o respuesta, query string, cabeceras (`Authorization`, `Cookie`), IP, contraseñas, tokens, `cause` ni pila de errores, y ningún `X-Request-Id` inválido. Un log que no puede escribirse nunca rompe ni retrasa la respuesta.

**Lista cerrada de líneas de texto no migradas.** Las líneas operativas de servicio (arranque y apagado del servidor y del worker, bus de eventos, `unit-of-work`, proyección, tiempo real, observadores, notificaciones, Redis, cola y respaldos de caché y de login) salen como JSON con los eventos de arriba. Quedan como texto libre solo la salida para personas de los CLI (`db`, `queue`, `reconcile`, `cutoffs`, `rebuild`), el cluster, la demostración del Event Loop, `queue-healthcheck` (escribe a `stderr` por contrato de Docker) y el sink por omisión del logger. Una prueba estática (`tests/logging-unification.test.ts`) fija el número de llamadas a `console` por archivo, de modo que una nueva falla hasta que alguien decida conscientemente migrarla o añadirla a la lista.

**Manejadores de proceso.** El servidor y el worker instalan `uncaughtException` y `unhandledRejection` (`src/infrastructure/process-handlers.ts`): registran `process_uncaught_exception` o `process_unhandled_rejection` y arrancan el mismo cierre ordenado de `SIGTERM`, pero con código de salida 1 para que `restart: unless-stopped` reinicie el contenedor. Si ya había un cierre en curso, el segundo fallo se registra y el proceso sale de inmediato con 1. `SIGTERM` y `SIGINT` no cambian.

**Gracia de parada en Docker.** `stop_grace_period` de `app` (15 s) debe ser al menos `max(QUEUE_SHUTDOWN_TIMEOUT_MS, COMPUTE_SHUTDOWN_TIMEOUT_MS) + 3 s`; con los valores por defecto la salida forzada del servidor es de 11 s y la del worker de 10 s, y el `worker` conserva su propio `stop_grace_period` de 15 s. Una gracia menor haría que Docker enviara `SIGKILL` antes de terminar el cierre ordenado.

## Pruebas por capas

La suite tiene cuatro capas, cada una con su carpeta, su sufijo y su script. Una guardia automática (`tests/test-layers.test.ts`) falla si un archivo está en la capa equivocada.

| Capa          | Archivos                       | Script                     | Servicios                                               |
| ------------- | ------------------------------ | -------------------------- | ------------------------------------------------------- |
| `unit`        | `tests/*.test.ts`              | `npm test`                 | Ninguno: repos en memoria, Redis falso, reloj inyectado |
| `integration` | `tests/integration/*.itest.ts` | `npm run test:integration` | PostgreSQL 16 y Redis 7 reales, en serie                |
| `e2e`         | `tests/e2e/*.e2e.ts`           | `npm run test:e2e`         | Servidor real (`src/server.ts`) con PostgreSQL y Redis  |
| `timing`      | `tests/timing/*.timing.ts`     | `npm run test:timing`      | Ninguno; en serie por sus umbrales absolutos de tiempo  |

- **Todo junto:** `npm run test:all` ejecuta unit, timing, integration y e2e. `npm test` nunca incluye timing, integration ni e2e, así que no falla por CPU compartida ni por servicios ausentes.
- **Servicios reales:** `npm run db:up && npm run redis:up`. Si PostgreSQL no responde (o Redis, en e2e), cada archivo de integración y e2e se omite con un aviso `SKIPPED ...` y sale con 0. Con `REQUIRE_SERVICES=1` esa omisión es un fallo; CI y `./init.sh` con `RUN_INTEGRATION=1` lo activan para que una suite verde implique que los servicios se ejercieron.
- **Fixtures compartidos:** `tests/support/` (mundos, actores, clientes HTTP, hasher, procesos y el cliente de servicios reales `live-api.ts`) y `tests/contracts/` (escenarios que se ejecutan sobre memoria y sobre PostgreSQL). `tests/helpers.ts` es el punto de entrada de la capa unit.
- **Regla de no duplicación:** un escenario cubierto por un contrato compartido no se repite en un `.itest.ts` ni en e2e; integration conserva solo lo que exige el servicio real (SQL, índices, transacciones, concurrencia, Redis, procesos) y e2e solo el flujo entre capas. `npm run test:inventory` lista archivos y títulos por capa, clasifica cada archivo (`unit`, `contract-adapter`, `service-specific`, `flow`, `timing`) y sale con 1 si hay duplicados sin justificar; los contratos compartidos y las excepciones con motivo viven en `tests/layer-manifest.json`.
- **Guardia de capas:** `npm run test:layers` ejecuta la guardia y la prueba del inventario (también corren dentro de `npm test`). Prohíbe en unit servicios reales, procesos del servidor, puertos fijos, `Date.now`/`Math.random` sin lista justificada, archivos temporales fijos y umbrales absolutos de reloj de pared menores a 1000 ms.
- **Determinismo:** `npm run test:order` ejecuta la capa unit en orden normal y luego en orden inverso y serial, y exige el mismo número de pruebas y 0 fallos. Las comprobaciones de no bloqueo del event loop son relativas a la duración del reporte en unit (`tests/reports-event-loop.test.ts`); los umbrales absolutos de RNF02 (250 ms) viven en `tests/timing/`.
- **Flujo E2E:** `tests/e2e/key-flow.e2e.ts` recrea la base `*_test`, migra y siembra, levanta `src/server.ts` con `PERSISTENCE_DRIVER=postgres` y Redis, y recorre por HTTP el flujo de auth, hogar, gasto repartido, deuda, liquidación y reportes (resumen, balance, distribución y exportación a Excel y PDF). Cada respuesta se valida contra el contrato OpenAPI y las cifras en centavos se comparan con un oráculo del propio archivo; incluye los casos 401 y 403 y termina el servidor con SIGTERM y salida 0. Es reejecutable sin limpieza manual; no lo ejecutes a la vez que `test:integration` porque ambos usan la misma base `*_test`.

### Cobertura

`npm run test:coverage` ejecuta la capa unit bajo [c8](https://github.com/bcoe/c8) (cobertura V8, sin servicios externos) e imprime el resumen. Sale con código distinto de 0 si alguna prueba falla o si líneas, sentencias, funciones o ramas quedan por debajo de 80 %. La configuración vive en `.c8rc.json`.

- **Qué se mide:** todo `src/**/*.ts`, incluso los archivos que ninguna prueba carga (`all`). Se excluyen `*.d.ts`, los `.js` heredados de `src` (`cluster.js`, `demo-event-loop.js`, `data/`, `middlewares/`, `streams/`), `tests/`, `scripts/` y `dist/`. Ningún `.ts` de `src` se excluye, ni siquiera los que solo declaran tipos.
- **Reportes:** consola, `coverage/lcov.info`, `coverage/coverage-summary.json` y `coverage/index.html`. `coverage/` no se versiona y c8 lo limpia en cada corrida.
- **Variante completa:** `npm run test:coverage:full` encadena unit, integration y e2e en un único directorio de datos V8 (con `REQUIRE_SERVICES=1` por defecto, así que exige PostgreSQL y Redis) y aplica el mismo umbral a la fusión. Los procesos hijo de las pruebas (servidor E2E, CLIs) reciben `NODE_V8_COVERAGE` desde `tests/support/process-helpers.ts`, de modo que su cobertura también se fusiona. No la ejecutes a la vez que `test:integration` ni `test:e2e`: comparten la base `*_test`.
- **Tiempo:** la medición de unit cuesta alrededor de un 12 % más que `npm test`; `:full` suma la integración (varios minutos).
- **Cifras (5 dic 2026, commit `2f98b10`, job `coverage` del CI):** unit (4 492 pruebas) 87,93 % de líneas y sentencias, 89,42 % de funciones y 96,19 % de ramas. La fusión completa (`:full`) se midió por última vez el 3 dic 2026 (commit `f8b6694`: 3 860 unit, 862 de integración y 44 de e2e, 26 min 4 s) con 96,68 % de líneas y sentencias, 98,35 % de funciones y 96,85 % de ramas; no se repitió con N31 a N54. En c8 las líneas y las sentencias coinciden y las «ramas» son bloques V8. La tabla vigente está en [`docs/operacion.md`](docs/operacion.md).
- **Lagunas:** en la fusión completa 51 de 493 archivos quedan bajo 80 % de líneas; los de más líneas sin cubrir son archivos que solo declaran tipos o interfaces (`application/compute-pool.ts`, `report-types.ts`, los puertos `domain/repositories/*`, `executive-report-data.ts`). Solo en unit, además, los repositorios y migraciones de PostgreSQL, que ejercen integration y e2e. El umbral es global, no por archivo.
- **CI:** el job `coverage` ejecuta `npm run test:coverage` y sube `coverage/` como artefacto.

## Verificación final

`npm run verify:final` (`scripts/verify-final.sh`) es el comando único y reproducible del cierre: sale con `0` solo si todos sus pasos pasan, y se detiene en el primero que falla. Exige PostgreSQL y Redis alcanzables (`npm run db:up && npm run redis:up`); si no responden, termina con un mensaje claro y distinto de 0 en vez de omitir pruebas. Corre en serie:

1. `RUN_INTEGRATION=1 REQUIRE_SERVICES=1 ./init.sh`: typecheck, `typecheck:tests`, lint, build, verificación del pool desde `dist/`, `npm test`, `test:layers`, `test:timing`, el smoke de flujos legados, `test:integration` y `test:e2e` (sin pruebas omitidas por servicios ausentes).
2. `npm run format:check`.
3. `npm run test:coverage` con el umbral de 80 % en líneas, sentencias, funciones y ramas.
4. El servidor construido (`dist/server.js`) en memoria y en un puerto libre, con el smoke propio: `GET /api/v1/health` con `"queue":"degraded"` y `npm run smoke:realtime`, sin fallos; el servidor se detiene siempre.
5. `docker compose config -q`: el compose es válido.

No incluye `npm run test:coverage:full` (varios minutos y comparte la base `*_test` con integration y e2e); ejecútalo aparte si lo necesitas. Los cambios por versión están en [`CHANGELOG.md`](CHANGELOG.md).

## Integración continua

El flujo `.github/workflows/ci.yml` corre en cada push a `main`, `dev`, `feat/**` y `chore/**` y en cada pull request hacia `main` o `dev` (no se ejecuta con tags). Usa Node 26 y tiene cinco jobs:

- `check`: `npm ci --ignore-scripts`, `typecheck`, `typecheck:tests`, `lint`, `format:check`, `build`, `npm test`, `npm run test:timing` y el smoke de flujos legados (`scripts/smoke-legacy.ts`).
- `integration`: `npm run test:integration` y `npm run test:e2e` contra PostgreSQL 16 y Redis 7 levantados como servicios, con `REQUIRE_SERVICES=1` (incluye las pruebas de la cola BullMQ, con un proceso worker real).
- `coverage`: `npm run test:coverage` (capa unit con umbral de 80 %) y subida de `coverage/` como artefacto; corre en paralelo a `check` y no lo reemplaza.
- `smoke`: arranca el servidor en memoria, comprueba que `GET /api/v1/health` informa `"queue":"degraded"` (doble en memoria) y ejecuta `npm run smoke:realtime`.
- `docker`: construye la imagen del `Dockerfile` y valida el compose con `docker compose config -q`.

`smoke` y `docker` esperan a que `check` termine bien. Para reproducirlo en local, desde `sgfpc/`:

```bash
npm run typecheck && npm run typecheck:tests && npm run lint && npm run format:check && npm run build && npm test
npm run db:up && npm run redis:up
REQUIRE_SERVICES=1 npm run test:integration && REQUIRE_SERVICES=1 npm run test:e2e
npm run test:timing
```

## Docker

El `docker-compose.yml` de la raíz del repositorio define `postgres:16-alpine`, `redis:7-alpine` (ambos con volumen persistente y healthcheck) la aplicación (`app`, construida con `sgfpc/Dockerfile`) y el `worker` de la cola (misma imagen, ver «Cola de trabajos»). Requiere Docker con Compose v2. Solo la API publica un puerto, y en `127.0.0.1` por defecto (`APP_BIND_ADDRESS`); PostgreSQL y Redis no se publican. Para desarrollo, `docker-compose.dev.yml` los publica solo en loopback y lo usan `db:up` y `redis:up`. `DB_PASSWORD` es obligatoria: Compose se niega a arrancar sin ella. Los scripts se ejecutan desde `sgfpc/` y leen `.env`: copia `.env.example` a `.env` antes de usarlos.

| Comando                      | Efecto                                                                                  |
| ---------------------------- | --------------------------------------------------------------------------------------- |
| `npm run docker:build`       | Construye la imagen de la aplicación                                                    |
| `npm run docker:up`          | Construye y levanta PostgreSQL, Redis, la API y el worker, y espera a que estén sanos   |
| `npm run docker:ps`          | Estado de los servicios                                                                 |
| `npm run docker:logs`        | Sigue los logs de la API                                                                |
| `npm run docker:down`        | Baja los contenedores sin borrar los volúmenes (nunca usa `-v`)                         |
| `npm run docker:backup`      | Toma un respaldo de la base ahora y aplica la retención                                 |
| `npm run docker:backup:list` | Lista los respaldos del volumen `pgbackups`                                             |
| `npm run db:up`              | Levanta solo PostgreSQL en 127.0.0.1 (override de desarrollo); no necesita `JWT_SECRET` |
| `npm run redis:up`           | Levanta solo Redis y espera a que esté en marcha; no necesita `JWT_SECRET`              |
| `npm run db:down`            | Baja los contenedores sin borrar los volúmenes                                          |

**Secreto.** Dentro del contenedor la aplicación corre con `NODE_ENV=production`, así que rechaza el `JWT_SECRET` de ejemplo (`dev-only-*`) y los de menos de 32 bytes. Genera uno y ponlo en tu `.env`:

```bash
echo "JWT_SECRET=$(openssl rand -base64 48)" >> .env
```

Sin un secreto válido el contenedor sale con el error de configuración (que nombra la variable sin mostrar su valor), Compose lo reintenta y `docker:up` termina con error.

**Arranque.** El `ENTRYPOINT` aplica las migraciones pendientes (`applied: …`, o `database schema is up to date`) y solo después escucha; si la migración falla, el contenedor sale sin llegar a `listening`. **Nunca siembra datos** y en producción `seed` está prohibido. `RUN_MIGRATIONS=0` omite el paso. Para datos de desarrollo, siembra desde tu máquina contra el puerto publicado de PostgreSQL con `npm run db:seed` (con `NODE_ENV` vacío y `DATABASE_URL` hacia `localhost`).

**Variables de Compose** (todas opcionales salvo `JWT_SECRET` y `DB_PASSWORD`): `APP_PORT` (puerto publicado de la API, defecto `3000`), `APP_BIND_ADDRESS` (interfaz de la API, defecto `127.0.0.1`), `TRUST_PROXY` (ver «Proxy inverso»), `DB_USER` y `DB_NAME` (defectos `postgres` y `backend_db`), `DB_PASSWORD` (obligatoria, sin defecto; `.env.example` trae un valor solo de desarrollo), `DB_PORT` y `REDIS_PORT` (puertos del override de desarrollo, solo loopback), `RUN_MIGRATIONS`, las variables `QUEUE_*` y `NOTIFICATIONS_*` de la tabla de entorno (heredadas por `app` y `worker`), `CORS_ORIGIN`, `JWT_EXPIRES_IN`, `PASSWORD_HASH_COST`, `DATABASE_POOL_MAX` y las variables `REFRESH_*` y `CORS_ALLOW_CREDENTIALS` de la sesión renovable. Compose fija `PERSISTENCE_DRIVER=postgres`, `DATABASE_URL` hacia el host `postgres` y `REDIS_URL=redis://redis:6379` dentro del contenedor; los valores de `.env` para esas tres no le afectan. Una contraseña con caracteres especiales requiere codificación URL en `DATABASE_URL`.

**Volúmenes.** `pgdata` guarda la base, `redisdata` los datos de Redis y `pgbackups` los respaldos de la base (ver «Respaldo y restauración de la base»); sobreviven a `docker:down`. `docker compose down -v` los **borra y destruye los datos**: ningún script npm lo usa.

**Verificación.**

```bash
curl http://localhost:3000/api/v1/health
PORT=3000 npm run smoke:realtime
docker compose --env-file .env -f docker-compose.yml exec app id
```

La imagen declara un `HEALTHCHECK` contra `/api/v1/health` y corre como el usuario `node`, sin `src`, `tests` ni dependencias de desarrollo. Con `node:26-alpine` por defecto (`--build-arg NODE_VERSION=…` en `docker build` para cambiar la mayor).

**Problemas típicos.**

- El contenedor se reinicia en bucle: `JWT_SECRET` ausente, `dev-only-*` o menor de 32 bytes.
- La migración falla con error de autenticación: cambiaste `DB_PASSWORD` después de crear el volumen `pgdata`; usa la contraseña original o borra el volumen a conciencia.
- `port is already allocated`: define `APP_PORT` con otro puerto.
- `DB_PASSWORD is required`: define `DB_PASSWORD` en `.env` y pasa `--env-file .env` si invocas `docker compose` a mano.
- Si Redis cae, la API sigue respondiendo y `services.redis` pasa a `down`; Compose solo ordena el arranque.

## Libreta y caché de vistas

`GET /api/v1/grupos/:id/libreta` (`RESOURCE_READ`) lista, paginada con `page` y `limit`, la libreta del hogar: los gastos vigentes y los préstamos, por fecha descendente y `id` ascendente al empatar. Cada entrada es `{ type: "expense" | "loan", id, description, amountInCents, date, involvedUserIds, implicitPayerShareInCents }`. Nunca incluye cuentas, saldos, movimientos ni compras a plazos. Solo acepta `page` y `limit` (otra clave da `400`, también antes de autorizar); no miembro `403`, hogar inexistente `404` para miembros y administrador, otros métodos `405`.

`balance`, `balances`, `deudas` y `libreta` se leen a través de una caché Cache-Aside por hogar (ámbito `rep:<hogarId>`, TTL `CACHE_TTL_LIST_SECONDS`). La autorización se comprueba antes de la caché y la paginación de la libreta se aplica después, de modo que una sola entrada sirve a todas las páginas. Cualquier escritura que cambie el hogar (gastos, participaciones, liquidaciones, préstamos, abonos y membresías) invalida el ámbito. Con Redis caído, o sin caché configurada, se calcula directamente. `X-Cache` solo aparece con `CACHE_DEBUG_HEADER=true`.

Límites aceptados: la invalidación es por hogar completo, no por vista; y con TTL una lectura puede devolver datos de hasta `CACHE_TTL_LIST_SECONDS` si el borrado de la clave falla.

## Proxy inverso

`TRUST_PROXY` controla `trust proxy` de Express y está apagado por defecto (vacío o `false`). Acepta un entero de 1 a 10 (saltos de confianza), o una lista separada por comas de `loopback`, `linklocal`, `uniquelocal`, direcciones IP o CIDR. Cualquier otro valor se rechaza al arrancar con código 2 y un error que nombra la variable sin mostrar el valor. Con un valor definido, `req.ip` (y con él la IP de la auditoría, de los eventos y del freno de login) sale de `X-Forwarded-For` solo a través de los saltos confiables. Defínelo solo cuando exista un proxy propio delante: con un valor demasiado alto un cliente puede falsificar su IP.

## Respaldo y restauración de la base

El servicio `backup` del `docker-compose.yml` usa `postgres:16-alpine` (la misma mayor que `postgres`), no publica puertos y corre `scripts/backup/pg-backup.sh loop`: toma un respaldo al arrancar y otro cada `BACKUP_INTERVAL_SECONDS`. El script se monta de solo lectura desde `sgfpc/scripts/backup`. Los respaldos viven en el volumen `pgbackups`, distinto de `pgdata`, y sobreviven a `docker:down`.

| Variable                  | Defecto | Rango     | Efecto                                                               |
| ------------------------- | ------- | --------- | -------------------------------------------------------------------- |
| `BACKUP_INTERVAL_SECONDS` | `86400` | 60-604800 | Segundos entre respaldos                                             |
| `BACKUP_RETENTION_COUNT`  | `7`     | 1-365     | Respaldos que se conservan; con intervalo diario son 7 días          |
| `BACKUP_ON_START`         | `1`     | 0 o 1     | Con `1` toma un respaldo al arrancar; con `0` espera un intervalo    |
| `BACKUP_ALLOW_OVERWRITE`  | `0`     | 0 o 1     | Solo para `restore`: permite como destino la base viva si está vacía |

Un valor fuera de rango o no numérico se rechaza al arrancar con código 2. Las credenciales salen de `DB_USER`, `DB_PASSWORD` y `DB_NAME`; el repositorio no guarda ninguna nueva.

**Formato y escritura.** Cada respaldo es un `pg_dump -Fc` (comprimido, sin dueños ni privilegios) llamado `zephyrus-<AAAAMMDDTHHMMSSZ>.dump` en UTC. Se escribe a un archivo temporal y solo se renombra si `pg_dump` termina bien y `pg_restore --list` lo lee; si algo falla no queda ningún `.dump` nuevo, se registra `backup failed: ...` y no se borra nada. En `loop` un fallo se registra y se reintenta en el siguiente intervalo. Los archivos quedan con modo `0600` y el directorio con `0700`.

**Retención.** Tras un respaldo válido se conservan solo los `BACKUP_RETENTION_COUNT` más recientes por sello del nombre. Es por conteo y no por edad: si el servicio falla un mes, el último respaldo bueno no se borra. Los archivos ajenos al patrón no se tocan.

**Respaldo manual y listado** (desde `sgfpc/`):

```bash
npm run docker:backup
npm run docker:backup:list
```

**Copiar un respaldo al equipo:**

```bash
docker compose --env-file .env -f docker-compose.yml cp backup:/backups/<archivo>.dump .
```

**Verificar un respaldo** (lee el catálogo del archivo sin tocar ninguna base):

```bash
docker compose --env-file .env -f docker-compose.yml exec backup sh /opt/backup/pg-backup.sh verify /backups/<archivo>.dump
docker compose --env-file .env -f docker-compose.yml exec backup pg_restore --list /backups/<archivo>.dump
```

**Restaurar en una base limpia.** El destino debe llamarse `^[a-z_][a-z0-9_]*$` y no tener tablas; se crea si no existe. Se rechaza la base viva (`DB_NAME`) salvo `BACKUP_ALLOW_OVERWRITE=1` y aun así solo si está vacía. La restauración usa `pg_restore --no-owner --exit-on-error --single-transaction`: si falla no queda ningún objeto parcial y la base creada en ese intento se elimina.

```bash
docker compose --env-file .env -f docker-compose.yml exec backup sh /opt/backup/pg-backup.sh restore /backups/<archivo>.dump restore_check
docker compose --env-file .env -f docker-compose.yml exec postgres psql -U postgres -d restore_check -c '\dt'
docker compose --env-file .env -f docker-compose.yml exec postgres dropdb -U postgres restore_check
```

El script termina con `restore ok <archivo> <base> <n> tables` tras comparar las tablas del catálogo del respaldo con las que existen en la base. Para dejar la restauración como base de la aplicación, apunta `DB_NAME` a la base restaurada o renombra bases con `ALTER DATABASE` con la API detenida; esa decisión es manual a propósito.

| Código | Significado                                             |
| ------ | ------------------------------------------------------- |
| 0      | Correcto                                                |
| 1      | Fallo operativo (`pg_dump`, verificación, restauración) |
| 2      | Configuración o uso inválidos                           |
| 3      | Destino de restauración no permitido o con tablas       |
| 4      | Archivo de respaldo ausente o ilegible                  |

**Salud.** El `healthcheck` del servicio ejecuta `pg-backup.sh health`: sano si el respaldo más reciente tiene menos de 2 × `BACKUP_INTERVAL_SECONDS`; sin respaldos aún, sano durante un intervalo desde el arranque.

**Advertencias y límites.**

- `docker compose down -v` borra también `pgbackups` y todas las copias: ningún script npm lo usa.
- Los respaldos viven en el mismo equipo que la base: no protegen de perder el disco ni el host. Cópialos fuera con `docker compose cp`.
- Los archivos no tienen cifrado: sin cifrado, quien lea el volumen lee los datos.
- No hay PITR ni archivado de WAL: se recupera al instante de cada respaldo, no a un punto intermedio.
- El servicio corre como `root` en su contenedor para escribir en el volumen; `umask 077` limita los modos. Para endurecerlo se puede fijar `user: postgres` en el servicio si el volumen se prepara con ese dueño.
- Cambiar `DB_PASSWORD` tras crear `pgdata` hace fallar el respaldo por autenticación, igual que a la API.
- Redis no se respalda: colas y caché son efímeros y reconstruibles.
- Un cliente `pg_restore` más nuevo que el servidor puede emitir `SET transaction_timeout`; el script lo detecta y restaura por SQL en una sola transacción. En el contenedor ambas versiones coinciden.

## Redis

`REDIS_PORT` del compose es el puerto **publicado** en tu máquina (defecto `6379`); si lo cambias, ajusta el puerto de `REDIS_URL`. La API no exige Redis: sin `REDIS_URL` no crea cliente, y con una URL inaccesible arranca igual, escribe un único aviso `[redis] unavailable` y reintenta con espera creciente (de 200 ms a 5 s) hasta que el servicio aparece, momento en que avisa una vez más. Una `REDIS_URL` mal formada aborta el arranque con código 1, nombrando la variable sin repetir su valor.

### Salud de servicios

`GET /api/v1/health` responde siempre `200` y añade el estado de cada servicio y los contadores de la cola:

```json
{
  "status": "ok",
  "timestamp": "2026-11-05T12:00:00.000Z",
  "services": { "database": "up", "redis": "down", "cache": "degraded", "queue": "down", "compute": "up" },
  "queue": null,
  "compute": {
    "driver": "workerpool",
    "totalWorkers": 0,
    "busyWorkers": 0,
    "idleWorkers": 0,
    "pendingTasks": 0,
    "activeTasks": 0
  }
}
```

Cada valor de `services` es `up` (el sondeo respondió a tiempo), `down` (falló o superó los 300 ms) o `disabled` (no hay conexión configurada: base en memoria o `REDIS_URL` ausente). Los sondeos corren en paralelo y la respuesta nunca incluye URL, host ni mensajes de error. `status` es `ok` mientras la base responda o no haya base (memoria) y `degraded` cuando `services.database` es `down`; Redis, caché, cola y cómputo caídos no lo cambian (la API sirve sin Redis) y el código es siempre `200`. `cache` es `up` (caché habilitada y respaldada por Redis), `degraded` (habilitada pero usando solo el LRU en memoria: sin `REDIS_URL` o con Redis caído) o `disabled` (`CACHE_ENABLED=false`).

Para consumidores y monitores: `services.database` es el estado del sondeo `SELECT 1` con tope de 300 ms (`up`, `down`) y con la base en memoria es `disabled` (no hay nada que sondear); `status: "degraded"` con `200` indica que el proceso atiende pero la base no responde (el healthcheck de Docker no reinicia la aplicación por una caída transitoria de PostgreSQL); el log emite `health_database_down` y `health_database_recovered` una vez por cambio de estado. `GET /api/health` (ruta heredada, sondeo de vida) sigue devolviendo la constante `{ "status": "ok" }` sin consultar la base. `tests/health-acceptance.test.ts` fija el contrato con los tres estados y `tests/integration/health-postgres.itest.ts` lo comprueba con PostgreSQL real.

`queue` es `up` (driver `redis` y Redis responde), `degraded` (driver `memory`), `down` (driver `redis` sin respuesta a tiempo) o `disabled` (sin cola configurada). Con `up` o `degraded`, el bloque `queue` del nivel superior trae `{ driver, waiting, active, delayed, failed, deadLettered, workers }` (enteros no negativos); en cualquier otro caso es `null`. Nunca incluye nombres de trabajo ni datos.

`compute` es `up` (pool de hilos `workerpool`), `degraded` (`COMPUTE_DRIVER=inline` o sondeo fallido) o `disabled` (sin pool configurado). El bloque `compute` del nivel superior trae `{ driver, totalWorkers, busyWorkers, idleWorkers, pendingTasks, activeTasks }` (lista blanca; nunca nombres de tarea ni datos) o `null`. Un pool caído no cambia `status`.

### Caché de lectura

La API aplica Cache-Aside con TTL a tres lecturas de entidades: el catálogo `GET /categoriagastos` y los listados `GET /gastos` y `GET /liquidacionpagos` (y su alias `/liquidaciones`), y al cálculo por hogar de los reportes (alcance `rep:<hogar>`, ver «Reportes»). `findById`, los listados de participaciones, hogares, miembros y usuarios, los balances y las escrituras nunca se cachean, y tampoco las consultas con `includeDeleted` o sin hogar (cuentan como `bypass`).

- **Dónde vive:** en decoradores de los repositorios (`src/infrastructure/cache/`), por debajo de la autorización. Un hit nunca evita una comprobación de permisos: 401, 403, 404 y 400 salen antes de llegar a la caché. Se almacena el resultado crudo del repositorio, no cuerpos HTTP; las participaciones de cada gasto se leen frescas después de la caché.
- **Clave y alcance:** `cache:v1:<entidad>:<alcance>:<token>:<digest>`. El alcance es el catálogo (`cat`) o el hogar (`exp:<hogar>`, `set:<hogar>`); el digest es el SHA-256 truncado de la consulta normalizada (página, límite, orden, filtros). No incluye usuario, correo ni IP.
- **TTL:** 300 s el catálogo y 60 s los listados (`CACHE_TTL_CATALOG_SECONDS`, `CACHE_TTL_LIST_SECONDS`). Toda clave que se escribe en Redis (entradas, tokens de versión y época) lleva TTL.
- **Invalidación:** cada alcance tiene un token de versión aleatorio; toda escritura de gastos, liquidaciones o categorías lo reemplaza (sin `KEYS`, `SCAN` ni `FLUSH`), de modo que las entradas anteriores quedan huérfanas y expiran solas. El almacenamiento es condicional al token leído al empezar, así que una lectura que arrancó antes de una escritura no repone datos viejos. Dentro de una transacción (`UnitOfWork`) las lecturas pasan directo y la invalidación se hace una sola vez al cerrarla, tanto si confirma como si revierte; ocurre antes de responder a quien escribió.
- **Respaldo LRU y degradación:** sin `REDIS_URL`, con Redis caído o ante cualquier fallo o timeout del almacén se usa un LRU en memoria acotado (`CACHE_LRU_MAX_ENTRIES`, TTL de memoria `CACHE_MEMORY_TTL_SECONDS`) y la respuesta sale de PostgreSQL, sin 5xx. Si una invalidación no llega a Redis, no se lee de él hasta repetirla con éxito: nunca se sirve una entrada anterior a una escritura. Hay un único aviso `[cache]` por transición. `services.cache` puede seguir en `degraded` tras volver Redis hasta la siguiente lectura cacheada (solo esa lectura recupera el modo); sin tráfico de listados permanece así. El LRU es por proceso y no se comparte: con varias réplicas sin Redis la obsolescencia máxima es el TTL de memoria.
- **Diagnóstico:** con `CACHE_DEBUG_HEADER=true` los listados cacheados añaden `X-Cache: HIT`, `MISS` o `BYPASS`; por defecto no hay cabecera. Las demás respuestas (por ejemplo los `DELETE`, cuyas guardas leen dentro de una transacción) no la llevan. Los contadores `hits`, `misses`, `bypass`, `errors` y `evictions` viven en memoria y no se exponen.
- **Límites conocidos:** cambios hechos directamente en SQL o por seeds fuera de la API solo se ven al expirar el TTL; las entradas huérfanas permanecen en Redis hasta su TTL (en despliegue conviene `maxmemory` con política `volatile-lru` o `volatile-ttl`); entre el commit y la invalidación (milisegundos) otra petición puede leer el listado anterior, pero nunca quien escribió. `CACHE_ENABLED=false` devuelve el comportamiento previo sin envolver nada.
- **Pruebas:** `npm test` las ejecuta herméticas (Redis falso y reloj inyectado). Con Redis y PostgreSQL reales: `npm run redis:up`, `npm run db:up` y `npm run test:integration` (`tests/integration/cache-redis.itest.ts` y `cache-postgres.itest.ts`; se omiten con aviso si el servicio no responde).

### Patrón Singleton para los clientes de conexión

`createSingleton` (`src/infrastructure/connections/singleton.ts`) devuelve un manejador con `get()`, `peek()` y `close()`: la instancia se crea de forma perezosa en el primer `get()`, es la misma en las llamadas siguientes, se libera una sola vez y, tras `close()`, `get()` falla en lugar de reabrir conexiones durante el apagado. Lo usan el cliente Redis (`ioredis`, aislado en `redis-connection.ts`) y el `DataSource` de PostgreSQL.

La unicidad es por proceso y no depende de una variable global: `src/server.ts`, la raíz de composición, crea un manejador por recurso (cada worker del cluster tiene los suyos) y los inyecta en `createApp`. Así cada prueba crea manejadores propios sin compartir estado; `resetForTests()` existe solo para ellas.

## Cola de trabajos (BullMQ)

La cola desacopla las tareas pesadas (p. ej. el envío de notificaciones) de la respuesta HTTP. El primer productor y su handler son las notificaciones de las liquidaciones (ver «Notificaciones»); los handlers se registran en `registerJobHandlers` (`src/application/register-job-handlers.ts`).

### Arquitectura

- **Puerto** (`src/application/job-queue.ts`): `JobQueue` (`enqueue`, `stats`, `deadLetters`, `retryDeadLetter`, `discardDeadLetter`, `close`), `JobWorker` (`register`, `start`, `stop`), `JobHandler`, `JobResult` y los errores `QueueUnavailableError` e `InvalidJobError`. `domain/` y `application/` no importan `bullmq` ni `ioredis` (lo comprueba `tests/dependencies.test.ts`).
- **Adaptadores** (`src/infrastructure/queue/`): `BullMqJobQueue` y `BullMqJobWorker` sobre Redis (`bullmq` fijado en 6.7.6) y el doble `InMemoryJobQueue`/`InMemoryJobWorker` con la misma semántica observable, usado con `QUEUE_DRIVER=memory` y en `npm test`. Una misma suite de contrato (`tests/contracts/job-queue-contract.ts`) se ejecuta contra ambos.
- **Conexiones propias:** BullMQ crea sus conexiones con opciones derivadas de `REDIS_URL`; no comparte el cliente de caché y login (`maxRetriesPerRequest: 0` es incompatible con un worker). Las claves llevan `QUEUE_PREFIX`.
- **Worker:** `npm run worker` (tsx) o `npm run start:worker` (compilado, `dist/worker.js`) como proceso independiente; con `QUEUE_EMBEDDED_WORKER=1` (defecto) el servidor arranca además uno en su propio proceso. El worker independiente se niega a arrancar (código 1) con el driver `memory` de la cola y con `PERSISTENCE_DRIVER=memory`, porque no habría nada que consumir ni estado compartido con la API: necesita Redis y PostgreSQL (ver «Notificaciones»).

### ack, nack y reintentos

Un handler devuelve `ack()` (el trabajo se completa) o `nack(motivo, { retry })`. Lanzar una excepción equivale a `nack` con `retry: true`. `nack` con `retry: false`, o un trabajo sin handler registrado para su `name`, va directo a la DLQ sin consumir intentos.

Cada intento fallido se reprograma con `min(QUEUE_BACKOFF_BASE_MS * 2^(n-1), QUEUE_BACKOFF_MAX_MS)` (sin jitter), con el estado visible `delayed`. Con los valores por defecto (5 intentos, base 1 s, tope 60 s):

| Intento que falla | Espera antes del siguiente |
| ----------------- | -------------------------- |
| 1                 | 1 s                        |
| 2                 | 2 s                        |
| 3                 | 4 s                        |
| 4                 | 8 s                        |
| 5                 | ninguna: va a la DLQ       |

### Dead letter queue

Un trabajo que agota los intentos o recibe `nack` sin reintento se copia a la cola `<QUEUE_NAME>-dlq` con su `id` original, `name`, `data`, el motivo saneado (sin pila, máximo 500 caracteres), `attempts`, `enqueuedAt` y `failedAt`. La copia es idempotente, no expira y el original fallido se conserva `QUEUE_FAILED_RETENTION_SECONDS`. Si el volcado falla, el trabajo queda en `failed` y el worker lo completa con un barrido idempotente al arrancar. No hay endpoints HTTP de administración (requerirían RBAC y auditoría); se opera por la CLI, desde `sgfpc/`:

```bash
npm run queue:dlq -- list [--with-data]   # JSON; sin data salvo --with-data
npm run queue:dlq -- stats
npm run queue:dlq -- retry <id>           # reencola con intentos nuevos y lo retira de la DLQ
npm run queue:dlq -- discard <id>
```

Sale con `0` en éxito, `1` ante un uso incorrecto, un error o el driver `memory`, y `2` si el `id` no existe.

### Productores y tolerancia a fallos de Redis

`enqueue` valida el nombre (1 a 100 caracteres), que `data` sea JSON y no supere `QUEUE_MAX_PAYLOAD_BYTES`, y el `jobId` opcional (sin `:` y no entero) que deduplica el encolado: devuelve `{ id, duplicate: true }` si ya existe, también en la DLQ. Con Redis caído falla en menos de `QUEUE_ENQUEUE_TIMEOUT_MS` con `QueueUnavailableError`; no hay degradación silenciosa a memoria, porque los trabajos se perderían y otros procesos no los verían. Quien encola desde una petición HTTP usa `enqueueBestEffort`, que nunca lanza, registra el fallo sin los datos y no espera más de ese plazo. El arranque del servidor y del worker no espera a Redis: avisan una vez `[queue] unavailable`, reconectan con espera creciente y avisan `[queue] recovered`.

### Despliegue horizontal y cierre

`docker-compose.yml` define el servicio `worker` (misma imagen, `node dist/worker.js`, con PostgreSQL y las migraciones ya aplicadas por `app`, healthcheck `node dist/queue-healthcheck.js`, que sale con 0 solo si Redis responde y hay al menos un worker activo en la cola) y fija `QUEUE_EMBEDDED_WORKER=0` en `app`. Varios workers se reparten los trabajos sin ejecutarlos dos veces:

```bash
docker compose --env-file .env -f docker-compose.yml up -d --build --scale worker=3
```

Ante SIGTERM o SIGINT el servidor cierra HTTP, luego el worker (deja de tomar trabajos y espera a los activos hasta `QUEUE_SHUTDOWN_TIMEOUT_MS`), el pool de cómputo, la cola, Redis y la persistencia; un segundo aviso no reinicia el cierre. Pasado el plazo se cierra sin confirmar y el trabajo se reasigna por estancamiento. `stop_grace_period` del servicio `worker` (15 s) debe superar `QUEUE_SHUTDOWN_TIMEOUT_MS` más 2 s si lo aumentas.

### Límites

- **Entrega al menos una vez:** un trabajo puede ejecutarse más de una vez (reasignación, cierre forzado); los handlers deben ser idempotentes. `jobId` solo deduplica el encolado.
- **Doble en memoria:** no es persistente ni se comparte entre procesos; es para pruebas y para `npm run dev` sin Redis.
- **Trabajos estancados:** un worker que muere sin confirmar libera el bloqueo tras `QUEUE_LOCK_DURATION_MS` y el trabajo vuelve a la cola; BullMQ lo declara fallido tras repetirse dos veces.
- **Pruebas:** `npm test` es hermético (doble en memoria, sin Redis). Con Redis real: `npm run redis:up` y `npm run test:integration` (`tests/integration/queue-*.itest.ts`; se omiten con aviso si Redis no responde).

## Cómputo en hilos

Las agregaciones y los cálculos pesados no deben ocupar el hilo del Event Loop (RNF02). El puerto `ComputePool` (`src/application/compute-pool.ts`) delega funciones puras, registradas por nombre en `src/application/compute/` (síncronas salvo las dos de exportación, que son asíncronas porque `pdfkit` y `write-excel-file` lo son y reciben sus generadores por inyección), a un pool de `worker_threads` gestionado con `workerpool` (`src/infrastructure/compute/`). La capa de aplicación consulta y autoriza, convierte entidades y `Money` a datos planos, llama a `pool.run(tarea, payload)` y reconstruye la respuesta; los hilos reciben solo datos serializables y nunca abren conexiones, importan repositorios ni leen `process.env`.

- **Acotado:** nunca más de `COMPUTE_MAX_WORKERS` hilos y `COMPUTE_QUEUE_MAX` tareas en espera; la siguiente falla al instante con `ComputeUnavailableError` (`saturated`).
- **Tiempo límite:** una tarea que supera `COMPUTE_TASK_TIMEOUT_MS` (o el `timeoutMs` de la llamada, si es menor) rechaza con `ComputeTimeoutError` y se termina su hilo; el pool sigue sirviendo.
- **Errores sin filtraciones:** todo fallo es `ComputeTaskError`, `ComputeTimeoutError` o `ComputeUnavailableError` con mensaje fijo; la pila, las rutas y el mensaje original solo quedan en `cause`.
- **Cierre:** ante SIGTERM el servidor cierra HTTP y el worker embebido, después el pool (espera a las tareas activas hasta `COMPUTE_SHUTDOWN_TIMEOUT_MS` y fuerza el resto) y luego cola, Redis y persistencia.
- **Cluster:** `src/cluster.js` no cambia; cada proceso hijo crea su propio pool, así que el máximo total es `procesos x COMPUTE_MAX_WORKERS` hilos (con 8 CPU y el defecto, 16). Baja `COMPUTE_MAX_WORKERS` al usar cluster. `src/worker.ts` (proceso BullMQ independiente) no crea pool.
- **Inline:** `COMPUTE_DRIVER=inline` ejecuta las tareas en el hilo principal; no puede interrumpir código síncrono, así que no aplica tiempo límite y bloquea el Event Loop. Sirve para pruebas y como contraste.
- **Tareas actuales:** diagnóstico (`diagnostic.cpu-burn`, `diagnostic.echo`, `diagnostic.thread-id`, `diagnostic.fail`, sin rutas que las invoquen) las siete de agregación de reportes (`reports.household-balance`, `reports.personal-balance`, `reports.household-distribution`, `reports.personal-distribution`, `reports.budget-vs-actual`, `reports.household-analytics`, `reports.simplified-debts`) y las tres de exportación (`reports.export-xlsx`, `reports.export-pdf`, `reports.export-csv`; ver «Reportes»).
- **Dev, build y Docker:** el worker (`worker-entry`) se resuelve junto al adaptador con su misma extensión (`.ts` bajo `tsx`, `.js` en `dist/`); `node scripts/verify-compute-dist.mjs` lo comprueba tras `npm run build` y forma parte de `./init.sh`.

### Prueba de no bloqueo (RNF02)

`tests/compute-event-loop.test.ts` arranca la app real y lanza `diagnostic.cpu-burn` calibrada para durar más de 1 s: con `workerpool`, `GET /api/v1/health` responde `200` en menos de 250 ms y el retraso máximo del Event Loop queda bajo ese umbral; con `inline`, la misma petición tarda más de 500 ms. Para ver las cifras:

```bash
npx tsx scripts/demo-compute-rnf02.ts
```

## Reportes

Cinco lecturas JSON (cuatro del hogar con su bloque personal y el reporte mensual personal) y tres exportaciones (Excel, PDF y CSV) protegidas bajo `/api/v1/reportes`, que agregan los hechos del hogar y las cuentas del solicitante (RNF02: salvo el reporte mensual, que es una agregación lineal acotada en el hilo principal; toda agregación y toda generación de archivos corre en el pool de hilos de «Cómputo en hilos»). Los importes son centavos enteros con sufijo `InCents`, las fechas ISO 8601 UTC y los porcentajes números con 2 decimales. Todas responden `{ data }` con `Cache-Control: no-store` (la caché es del servidor, no del cliente); otros métodos dan `405` con `Allow: GET, HEAD` (las exportaciones responden un archivo y solo admiten `GET`; ver «Exportación a Excel y PDF»).

| Ruta                                 | Qué responde                                                                                                     |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------------- |
| `GET /reportes/balance`              | Balance patrimonial: deudas netas del hogar y cuentas, crédito y deuda a plazos del solicitante                  |
| `GET /reportes/distribucion-gastos`  | Gasto por categoría y persona (hogar) y por cuenta y categoría (personal)                                        |
| `GET /reportes/gasto-vs-presupuesto` | Gasto real contra presupuesto por categoría: consumido, porcentaje y desvío                                      |
| `GET /reportes/analitica`            | Serie mensual, promedios, tendencia y comparativa por miembro del hogar, y gráfico de deudas netas simplificadas |
| `GET /reportes/mensual`              | Reporte mensual personal: ingresos y gastos sin transferencias, desglose, abonos y deuda por tarjeta             |
| `GET /reportes/exportar/excel`       | Reporte ejecutivo del hogar como libro `.xlsx` (seis hojas)                                                      |
| `GET /reportes/exportar/pdf`         | El mismo reporte como PDF A4 con numeración de páginas                                                           |
| `GET /reportes/exportar/csv`         | El mismo reporte como CSV UTF-8 (alias: `GET /reports/export-csv`)                                               |

### Filtros

`grupo` (UUID del hogar, obligatorio; `400` si no es UUID) y como máximo uno de: `mes` (`AAAA-MM` o `1` a `12`, igual que `/gastos` y `/presupuestos`) o la pareja `from` + `to` (ISO 8601 con zona, intervalo semiabierto `[from, to)`, máximo 366 días). Sin `mes` ni rango el periodo es el mes en curso en `America/Mexico_City`, salvo en `analitica`, cuya ventana por defecto son los últimos 6 meses calendario terminando en el mes en curso (una serie de un solo punto no sirve para tendencias). La consulta es estricta: una clave desconocida, `mes` junto a `from` o `to`, solo uno de `from` o `to`, `from >= to` o un rango mayor de 366 días dan `400 invalid_request` con `details`.

```bash
curl -s -H "Authorization: Bearer $TOKEN" "http://localhost:3000/api/v1/reportes/balance?grupo=$GROUP_ID"
curl -s -H "Authorization: Bearer $TOKEN" "http://localhost:3000/api/v1/reportes/distribucion-gastos?grupo=$GROUP_ID&mes=2026-11"
curl -s -H "Authorization: Bearer $TOKEN" \
  "http://localhost:3000/api/v1/reportes/gasto-vs-presupuesto?grupo=$GROUP_ID&from=2026-10-01T06:00:00Z&to=2026-12-01T06:00:00Z"
curl -s -H "Authorization: Bearer $TOKEN" "http://localhost:3000/api/v1/reportes/analitica?grupo=$GROUP_ID"
curl -s -H "Authorization: Bearer $TOKEN" "http://localhost:3000/api/v1/reportes/mensual?mes=2026-11&grupo=$GROUP_ID"
```

### Qué significa cada cifra

- **`balance`:** `household.members` trae el saldo neto de cada miembro desde `saldos_cruzados` (la misma fuente de `GET /grupos/:id/balances`): positivo, le deben; negativo, debe; la suma es 0; incluye a quien tiene 0; orden por neto descendente e id. `household.totalOwedInCents` es la suma de los netos positivos. `period` trae el gasto del hogar en el periodo filtrado (`expenseCount`, `expensesInCents`). `personal` suma `assetsInCents` (saldos `DEBIT` y `CASH`), `creditUsedInCents` (saldos `CREDIT`, que son deuda usada), `creditLimitInCents`, `availableCreditInCents`, `creditUtilizationPercent` (`null` sin límite), `installmentDebtInCents` (deuda restante de compras a plazos activas; informativa, aún no cargada a las tarjetas: cada mensualidad entra en el crédito usado al pagarse; ver «Resumen por cuenta») y `netWorthInCents = assetsInCents - creditUsedInCents`. Los saldos de cuentas y deudas son el estado vigente al instante `asOf`: las cuentas solo guardan el saldo actual, así que no hay balance a una fecha pasada. Un solicitante sin cuentas recibe `accounts: []` y totales 0; un hogar sin gastos responde `200` con ceros (nunca `404`).
- **`distribucion-gastos`:** `household` reparte los gastos no eliminados del periodo por categoría (`categoryId`, `categoryName`, `count`, `totalInCents`, `percent`; total descendente e id) y por persona: `paidInCents` es lo que pagó y `owedInCents` su parte (sus participaciones más la parte no asignada de los gastos que pagó, el mismo criterio de los balances), de modo que ambas columnas suman el total del hogar; orden por pagado descendente e id. `personal` reparte los movimientos `EXPENSE` del periodo de las cuentas del solicitante por cuenta y por categoría de movimiento (sin categoría es `OTHER`; es otra taxonomía que la del hogar); transferencias e ingresos no cuentan. Los porcentajes se redondean a 2 decimales, así que la suma puede no ser exactamente 100. Los gastos del hogar no tienen cuenta asociada, por eso «por cuenta» solo existe en `personal`.
- **`gasto-vs-presupuesto`:** una fila por presupuesto del hogar cuyo periodo se solapa con el filtro (`budgetId`, `categoryId`, `categoryName`, `periodStart`, `periodEnd`, `limitInCents`, `consumedInCents`, `remainingInCents`, `deviationInCents`, `usedPercent`, `exceeded`). `consumedInCents` suma los gastos de esa categoría en el periodo propio del presupuesto (no recortado al filtro), para que `usedPercent` sea comparable con el límite; `remaining = limit - consumed`, `deviation = consumed - limit` (positivo, excedido) y `exceeded` solo es `true` si `consumed > limit` (igual al límite no excede). `unbudgeted` lista las categorías con gasto en el periodo filtrado y sin presupuesto solapado; `totals` suma las filas (`usedPercent` es `null` sin filas). Un hogar sin presupuestos responde `200` con `rows: []` y todo el gasto en `unbudgeted`. Orden de filas: desvío descendente, categoría y presupuesto.
- **`analitica`:** solo del hogar (sin bloque `personal`: no hay ingresos del hogar en el modelo). Responde `groupId`, `asOf`, `period` (la ventana efectiva), `series`, `summary`, `trend`, `members` y `debts`; un hogar sin gastos responde `200` con la serie en cero, los miembros en cero y las deudas saldadas.
  - **`series`:** una fila por mes calendario de `America/Mexico_City` que toca la ventana (hasta 14 en un rango de 366 días desfasado), con ceros en los meses sin gasto y en orden cronológico: `month` (`AAAA-MM`), `from` y `to` (límites del mes, sin recortar a la ventana), `complete`, `expenseCount`, `totalInCents`, `averageExpenseInCents` (total entre gastos, redondeado; 0 sin gastos) y `changePercent` (variación porcentual del total respecto del mes anterior con signo; `null` en la primera fila o si el anterior es 0). Un mes es `complete` si cabe entero en la ventana y ya terminó: el mes en curso y los meses recortados por un rango libre no lo son. La suma de la serie coincide con `household.expenseCount` y `household.totalInCents` de `distribucion-gastos` para la misma ventana.
  - **`summary`:** `expenseCount` y `totalInCents` de toda la ventana. Sobre los meses completos: `monthsCounted`, `averageMonthlyInCents`, `medianMonthlyInCents` (con cantidad par, el promedio de los dos centrales redondeado), `highestMonth` y `lowestMonth` (empate: el mes más antiguo); todos `null` si no hay meses completos (p. ej. con `mes` igual al mes en curso). `expense` va sobre todos los gastos de la ventana: `averageInCents`, `p50InCents`, `p90InCents` (método del rango más cercano, `ordenados[ceil(p/100 * n) - 1]`, siempre un importe que existe) y `maxInCents`; con 0 gastos, ceros.
  - **`trend`:** regresión lineal de mínimos cuadrados sobre los totales de los meses completos con `x = 0..n-1` (`method: "linear-regression"`, `points` = n; las sumas usan enteros exactos). Con menos de 3 puntos `direction` es `insufficient_data` y las pendientes `null`. Con 3 o más: `slopeInCentsPerMonth` (redondeada), `slopePercentOfMean` (pendiente entre la media, con 2 decimales; `null` si la media es 0) y `direction` `up` si `slopePercentOfMean >= 5`, `down` si `<= -5` y `flat` en otro caso (umbral constante `TREND_FLAT_THRESHOLD_PERCENT = 5`, arbitrario).
  - **`members`:** un registro por miembro actual y por cada persona que pagó o participó en un gasto de la ventana (un ex miembro), solo con `userId`: `paidInCents`, `owedInCents` (misma definición que `distribucion-gastos`: participaciones más la parte no asignada de lo que pagó), `balanceInCents = paid - owed` (positivo: aportó más de lo que consumió), `paidPercent` y `owedPercent` del total (0 si el total es 0), `expenseCount` (gastos que pagó), `averageMonthlyPaidInCents` (pagado en meses completos entre `monthsCounted`; `null` sin meses completos) y `paidByMonthInCents` y `owedByMonthInCents` alineados 1:1 con `series`. Orden por pagado descendente e id. Coinciden con `byPerson` de `distribucion-gastos` y, por mes, con un oráculo escrito sobre los datos en las pruebas (misma definición de pagado y debido); el caso de uso heredado `GenerateMonthlyReport` se retiró y `GET /reportes/mensual` lo sustituye.
  - **`debts`:** datos del gráfico de deudas netas simplificadas; es el estado vigente de `saldos_cruzados`, independiente de la ventana. `nodes` trae `{ userId, netInCents }` de cada miembro (incluso con 0, y de quien conserve saldo aunque ya no sea miembro), igual que `balance`; `edges` son los pagos mínimos de `simplifyDebts` (`{ debtorId, creditorId, amountInCents }`, por monto descendente) y son idénticos a `GET /grupos/:id/deudas`; `totalTransferInCents`, `transferCount` y `settled`. La suma de netos es 0 y hay como máximo (nodos con neto distinto de 0) - 1 aristas.

### Reporte mensual personal

`GET /reportes/mensual` (RF-39, RF-40) devuelve, para el mes pedido, los ingresos y gastos totales de las cuentas propias del solicitante sin contar las transferencias, su desglose por categoría, cuenta y persona, los abonos a tarjetas y la deuda por tarjeta.

- **Parámetros:** solo `mes` (`AAAA-MM` o `1` a `12`, igual que el resto; sin él, el mes en curso) y `grupo` (UUID del hogar, opcional). Cualquier otro parámetro (`from`, `to`, `dias`…), repetido o mal formado responde `400 invalid_request` tras autenticar y autorizar; no existen `/reportes/mensual/:id` ni `/reports/monthly`.
- **Mes y zona:** el mes es el calendario de `America/Mexico_City` con intervalo semiabierto `[from, to)`: un movimiento a las 23:59:59,500 del último día es del mes y uno a las 00:00:00 del siguiente no. La respuesta trae `month` (`AAAA-MM`), `from` y `to` (ISO UTC) y `timeZone`; no depende de la zona del proceso.
- **Qué entra:** `totalIncomeInCents` suma los `INCOME` y `totalExpensesInCents` los `EXPENSE` (incluidos los cargos de mensualidades de compras a plazos) de las cuentas propias de cualquier tipo; `netInCents = ingresos - gastos`. Un `INCOME` sobre una tarjeta cuenta como ingreso. Las transferencias no suman a ingresos ni a gastos, ni siquiera entre cuentas propias.
- **Desglose:** `byCategory` (`category`, `totalInCents`: gastos por categoría de movimiento, `OTHER` si no tienen; total descendente y categoría ascendente) y `byAccount` (`accountId`, `name`, `type`, `incomeInCents`, `expensesInCents`: solo cuentas con actividad, por nombre). Ambos suman los totales. `byPerson` (`userId`, `paidInCents`, `owedInCents`, por `userId`) solo existe con `grupo`: pagado y debido en los gastos del hogar del mes, con la misma definición que `distribucion-gastos`; sin `grupo` es `[]` y las cifras personales no cambian. El acceso al grupo se autoriza como en los demás reportes (`403` ajeno, `404` inexistente para el administrador global).
- **Abonos:** `cardPayments` trae `totalInCents` y `payments` (`accountId`, `name`, `totalInCents`, `count`) con las transferencias del mes hacia una tarjeta propia; no son ingreso ni gasto.
- **Deuda por tarjeta:** `cards` tiene una fila por tarjeta propia, con o sin actividad: `chargesInCents` y `paymentsInCents` del mes, y `balanceInCents`, `creditLimitInCents`, `installmentDebtInCents` y `totalDebtInCents` al momento de la consulta (los mismos valores de `GET /cuentas/:id/resumen`), no al cierre del mes consultado.
- **Propiedad:** solo cuentas del usuario autenticado, también para el administrador global y el lector global (que reciben `200` con lo propio). Un usuario sin cuentas recibe ceros y arreglos vacíos.
- **Lectura acotada:** una sola consulta por rango de fecha y cuentas (origen o destino) con tope de 100000 filas; si se excede responde `422 unprocessable_entity`. Los índices `ix_movements_account_date` e `ix_movements_destination_date` (migración `1793787660000`) la sirven. No se cachea.

### Exportación a Excel y PDF

`GET /reportes/exportar/excel` (`.xlsx`) y `GET /reportes/exportar/pdf` devuelven el **reporte ejecutivo del hogar**: los bloques del hogar de `balance`, `distribucion-gastos`, `gasto-vs-presupuesto` y `analitica` (con el gráfico de deudas netas), obtenidos con los mismos casos de uso y la misma caché que las rutas JSON y renderizados en un hilo del pool (`reports.export-xlsx` y `reports.export-pdf`). El `.xlsx` lo escribe `write-excel-file` (entrada `/universal`) y el PDF `pdfkit`, ambos con versión exacta y cargados de forma diferida dentro del hilo (los hilos que solo agregan no pagan su memoria).

```bash
curl -s -H "Authorization: Bearer $TOKEN" -o reporte.xlsx "http://localhost:3000/api/v1/reportes/exportar/excel?grupo=$GROUP_ID"
curl -s -H "Authorization: Bearer $TOKEN" -o reporte.pdf "http://localhost:3000/api/v1/reportes/exportar/pdf?grupo=$GROUP_ID&mes=2026-11"
curl -s -H "Authorization: Bearer $TOKEN" -o rango.pdf \
  "http://localhost:3000/api/v1/reportes/exportar/pdf?grupo=$GROUP_ID&from=2026-06-01T06:00:00Z&to=2026-12-01T06:00:00Z"
```

- **Filtros y ventana:** los mismos de `analitica` (`grupo`, y como máximo `mes` o `from` + `to`); sin filtros, **los últimos 6 meses calendario** terminando en el mes en curso, y todos los bloques del archivo usan esa misma ventana. Por eso, sin filtros, `balance`, `distribucion-gastos` y `gasto-vs-presupuesto` del archivo cubren 6 meses y no el mes en curso de sus rutas JSON; cada bloque coincide con su ruta consultada con esa ventana explícita (`from`/`to`).
- **Respuesta:** `200` con el archivo como cuerpo binario (no `{ data }`), `Content-Type` exacto (`application/vnd.openxmlformats-officedocument.spreadsheetml.sheet` o `application/pdf`), `Content-Disposition: attachment; filename="reporte-ejecutivo-AAAAMMDD-AAAAMMDD.xlsx"` (primer y último día incluido de la ventana en `America/Mexico_City`; nunca el nombre ni el id del hogar), `Content-Length`, `Cache-Control: no-store` y `X-Content-Type-Options: nosniff`. Solo `GET`: `HEAD` y los demás métodos dan `405` con `Allow: GET` (generar el archivo para descartarlo sería un desperdicio).
- **Hojas del `.xlsx`**, en este orden: `Resumen` (clave-valor: hogar, periodo, fecha de generación, gasto total y número de gastos, promedio y mediana mensual, mes más alto y bajo, tendencia, total adeudado, presupuesto y pagos para saldar), `Balance`, `Distribución` (por categoría y por persona), `Presupuesto` (filas, sin presupuesto y totales), `Analítica` (serie mensual, resumen, percentiles, tendencia y comparativa por miembro con columnas mensuales de pagado y correspondiente) y `Deudas` (nodos y pagos mínimos, o `Hogar saldado`). Los importes son celdas numéricas en pesos con formato de moneda (centavos / 100), los porcentajes celdas numéricas con formato `0.00"%"`, los conteos enteros, y un valor `null` es una celda vacía. Las columnas `Id de usuario` y el desglose mensual por miembro solo están en el `.xlsx`.
- **Secciones del PDF** (A4 vertical, Helvetica estándar): Resumen ejecutivo, Balance del hogar, Distribución del gasto, Gasto contra presupuesto, Analítica del gasto y Deudas netas simplificadas (lista `<deudor> paga <monto> a <acreedor>` o `Hogar saldado`), con encabezado de título, hogar, periodo y fecha de generación, tablas largas que repiten el encabezado al cambiar de página y pie `Página n de m`. Los metadatos solo llevan título y asunto fijos y la fecha de creación igual a la de generación (sin autor); con la misma entrada el PDF sale idéntico byte a byte (el `.xlsx` no: el zip marca la hora de escritura).
- **Cifras y fechas:** dinero con aritmética entera, `$1,234.56` y `-$1,234.56` (nunca coma flotante); porcentajes con dos decimales (`12.50%`, `N/D` si es `null` en el PDF); fechas `dd/mm/aaaa` en `America/Mexico_City` (un gasto a las 23:30 del 30 de noviembre cae en el 30 aunque en UTC ya sea 1 de diciembre), con el `to` exclusivo mostrado como último día incluido; meses como `nov 2026` en el PDF y `2026-11` en el `.xlsx`; tendencia como `Al alza`, `A la baja`, `Estable` o `Datos insuficientes (se requieren 3 meses completos)`.
- **Privacidad y nombres:** solo hogar. El archivo no contiene cuentas, saldos, créditos ni movimientos personales de nadie, tampoco para el administrador del hogar ni el global: la exportación usa `executeHousehold` de `GetBalanceReport` y `GetDistributionReport`, que no leen cuentas, compras a plazos ni movimientos del solicitante (`execute`, usado por las rutas JSON, no cambia). A diferencia de los JSON (solo `userId`), el documento muestra el **nombre** (`User.name`) de los miembros del hogar y de quien aparezca en gastos o deudas, nunca el correo; quien ya no existe o no es visible aparece como `Ex miembro (<8 primeros caracteres del id>)`. Un informe lleno de UUID no serviría fuera del cliente que resolvería los nombres.
- **Saneo:** los textos de usuario (hogar, categorías, miembros) se limpian de caracteres de control antes de escribirse. Las fuentes estándar del PDF solo cubren Latin-1 (`U+0020-U+007E` y `U+00A0-U+00FF`): cualquier otro carácter, como emoji o CJK en un nombre, sale como `?` (el español completo funciona). El `.xlsx` conserva Unicode, y todas sus celdas de texto son cadenas, nunca fórmulas: un nombre que empieza por `=`, `+`, `-` o `@` aparece literal y no se evalúa.
- **Límites:** además de `MAX_REPORT_FACTS` (100000 filas de hechos por lectura), `MAX_EXPORT_ROWS` = 5000 filas en las tablas del documento (se comprueba antes de generar) y `MAX_EXPORT_BYTES` = 5 MiB de archivo (se comprueba al terminar); cualquiera de los tres da `422 unprocessable_entity` con el JSON de error estándar, nunca un archivo parcial. Son constantes de `src/application/report-period.ts`, sin variable de entorno; las pruebas las inyectan con `reportExportMaxRows` y `reportExportMaxBytes`.
- **Sin caché del binario:** el archivo no se guarda en Redis ni en memoria (lleva la fecha de generación); los datos que lo alimentan sí pasan por la caché `rep:<hogar>`, así que toda escritura que invalida los reportes invalida también el siguiente archivo, y con la caché caída o deshabilitada el archivo se genera igual.
- **Variables del pool que afectan a la exportación:** `COMPUTE_DRIVER` (`workerpool` genera en un hilo; `inline` lo hace en el hilo principal y bloquea el Event Loop), `COMPUTE_TASK_TIMEOUT_MS` (acota la generación: al vencer, `504 gateway_timeout`), `COMPUTE_QUEUE_MAX` (acota las tareas en espera, y con ellas las exportaciones concurrentes: la siguiente da `503` con `Retry-After: 1`), `COMPUTE_MAX_WORKERS` y `COMPUTE_MIN_WORKERS` (hilos disponibles; cada hilo que exporta carga las librerías una vez) y `COMPUTE_SHUTDOWN_TIMEOUT_MS` (espera a las exportaciones activas al cerrar). Una exportación encola unas seis tareas pequeñas de agregación y una de generación. El `.xlsx` además comprime el zip con `fflate` en un hilo anidado propio de la librería, que no cuenta contra `COMPUTE_MAX_WORKERS`.
- **No bloqueo (RNF02):** con `workerpool` y un reporte de 5000 filas, `/health` responde en pocos milisegundos y el retraso del Event Loop se mantiene muy por debajo de 250 ms mientras se genera cada formato; con `inline` el mismo trabajo ocupa el hilo principal (`tests/reports-export-event-loop.test.ts`, que mide la generación sola justo antes y compara de forma relativa).
- **Verificación:** `tests/reports-export-oracle.test.ts` abre el `.xlsx` y lee el PDF con lectores propios sin dependencias (`tests/support/export-readers.ts`) y compara cada hoja y sección con las respuestas JSON de la misma ventana; se complementan con `unzip -t` y `pdftotext` cuando existen en la máquina.
- **Humo:** `tests/reports-smoke.test.ts` ejercita contra la app real las cinco rutas `/reportes/*` (`analitica`, `balance`, `distribucion-gastos`, `exportar/excel` y `exportar/pdf`): sin token responden `401` (la autenticación va antes de validar) y con token comprueba `200`, `403` y `404` por HTTP.

### Exportación a CSV

`GET /reportes/exportar/csv` y su alias `GET /reports/export-csv` devuelven el mismo reporte ejecutivo del hogar como texto plano. **Alias = misma operación**: el mismo manejador, parámetros, autorización y respuestas (hay un test que recorre las dos rutas); la ruta en español sigue la familia `/reportes/*` junto a `exportar/excel` y `exportar/pdf`, y la ruta en inglés la pide el contrato de la entrega. El CSV se deriva del mismo documento (`ExecutiveDocument`) que el `.xlsx` y el PDF, así que con los mismos filtros las cifras coinciden y hereda la privacidad y la caché de datos de la exportación a Excel y PDF; se genera con la tarea `reports.export-csv` en el pool de hilos, sin bloquear el Event Loop.

```bash
curl -s -H "Authorization: Bearer $TOKEN" -o reporte.csv "http://localhost:3000/api/v1/reportes/exportar/csv?grupo=$GROUP_ID"
curl -s -H "Authorization: Bearer $TOKEN" -o reporte-nov.csv "http://localhost:3000/api/v1/reports/export-csv?grupo=$GROUP_ID&mes=2026-11"
```

- **Filtros:** los mismos de las otras exportaciones (`grupo`, y como máximo `mes` o `from` + `to`); sin filtros, los últimos 6 meses calendario. Mismos `400`, `401` (antes de validar), `403` y `404`; `HEAD` y los demás métodos dan `405` con `Allow: GET` en ambas rutas.
- **Formato:** `200` con `Content-Type: text/csv; charset=utf-8`, `Content-Disposition: attachment; filename="reporte-ejecutivo-AAAAMMDD-AAAAMMDD.csv"`, `Content-Length`, `Cache-Control: no-store` y `X-Content-Type-Options: nosniff`. El cuerpo es UTF-8 con **marca BOM** (`EF BB BF`, para que Excel lea bien tildes y `ñ`; un lector que no la quite verá un carácter extra en la primera celda), filas terminadas en `\r\n` (RFC 4180) y coma como separador. Los importes salen en **pesos con punto decimal y dos decimales, sin símbolo ni separador de miles** (`-1234.56`, `0.00`), calculados con aritmética entera desde los centavos; los porcentajes con dos decimales sin `%` (`12.50`); un valor `null` es un campo vacío y los booleanos `Sí` o `No`.
- **Diseño:** título y subtítulo del documento (hogar, periodo, fecha de generación) y, por cada sección (`Resumen`, `Balance`, `Distribución`, `Presupuesto`, `Analítica`, `Deudas`), una fila con su título seguida de sus bloques: un dato es una fila `etiqueta,valor`, una tabla lleva su fila de encabezados, sus filas y su fila de totales, una lista un elemento por fila y una fila vacía separa bloques y secciones. Incluye `Id de usuario` y las columnas mensuales por miembro, como el `.xlsx`. Un hogar sin datos produce un CSV válido con la nota `Sin datos en el periodo`.
- **Escapado y guarda de fórmulas:** un campo con comillas, comas, saltos de línea o espacios en los extremos va entre comillas y las comillas internas se duplican (RFC 4180). Un texto que empiece por `=`, `+`, `-`, `@`, tabulador o retorno de carro lleva un apóstrofo delante para que la hoja de cálculo lo lea como texto y no lo evalúe (OWASP CSV Injection); los importes numéricos no se prefijan. Por ejemplo, un hogar llamado `=HYPERLINK("http://x","y")` sale como `Hogar,"'=HYPERLINK(""http://x"",""y"")"`.
- **Límites:** los mismos que Excel y PDF (`MAX_EXPORT_ROWS` = 5000 y `MAX_EXPORT_BYTES` = 5 MiB, además de `MAX_REPORT_FACTS`): `422 unprocessable_entity` con el JSON de error estándar, nunca un CSV parcial; `503` con `Retry-After: 1` si el pool está saturado y `504` si la generación excede su tiempo límite.
- **Sin caché ni streaming:** el archivo no se guarda en ninguna caché (lleva la fecha de generación) y la respuesta se envía completa. No se transmite por tramos porque un error a mitad de la transmisión dejaría un archivo truncado con `200` y sin `Content-Length`; con el tope de 5 MiB el buffer completo es seguro y permite rechazar con `422` antes de escribir.
- **Smoke:** `tests/reports-smoke.test.ts` ejercita las rutas CSV por HTTP real y `tests/reports-export-csv-*.test.ts` cubren el escapado, el oráculo contra el `.xlsx` y el JSON, la privacidad, la caché y la paridad `inline`/`workerpool`.

### Privacidad

La autorización (`authorizeInGroup` con `RESOURCE_READ`) ocurre en la capa de aplicación y antes de leer la caché o los datos: miembro del hogar (cualquier rol, incluido el lector) y `HOUSEHOLD_ADMIN` global reciben `200`; quien no pertenece recibe `403` exista o no el hogar; el administrador global recibe `404` si no existe; sin token, `401` antes de validar la consulta. El historial del hogar no revela cuentas privadas: el bloque `household` solo expone ids de usuario (sin nombres ni correos) y el bloque `personal` contiene únicamente las cuentas y movimientos del solicitante, también para el administrador del hogar y el global; ningún dato ni total de las cuentas de otros miembros aparece en respuestas, caché ni registros. Las cuentas y movimientos de `/api/v1/accounts` pertenecen al usuario autenticado, así que `personal` trae las cuentas que el solicitante creó (solo las suyas).

### Agregación en el pool

El caso de uso consulta y autoriza, lee hechos planos con el puerto `IReportDataRepository` (consultas estrechas por hogar o cuentas y rango, acotadas con `limit`), llama a `computePool.run(tarea, payload)` y compone la respuesta (los nombres de categoría se resuelven fuera del pool y de la caché). Las tareas son funciones puras sin imports de Node: dan el mismo resultado con `workerpool` e `inline` (hay una prueba de paridad). `analitica` ejecuta dos tareas en paralelo (`reports.household-analytics` y `reports.simplified-debts`; la mitad estadística y la de deudas). Con más de `100000` filas de hechos responde `422 unprocessable_entity` sin ejecutar la tarea: acota el periodo. Con `COMPUTE_DRIVER=workerpool` el Event Loop sigue libre durante el reporte (`tests/reports-event-loop.test.ts`: con 100000 gastos, `/health` responde en pocos milisegundos mientras el mismo reporte en el hilo principal lo bloquea cerca de un segundo; esa cifra es de `gasto-vs-presupuesto`, mientras que `analitica` es lineal y tarda unos 50 ms con el mismo tope de filas, así que su prueba solo exige que el hilo principal quede ocupado en proporción a lo que tarda la tarea).

### Caché e invalidación

Solo el cálculo por hogar se cachea (bloque `household` de balance y distribución, toda la comparativa de presupuestos y todo `analitica`), con la capa de «Caché de lectura»: alcance `rep:<hogar>`, TTL de `CACHE_TTL_LIST_SECONDS` y clave por informe y periodo normalizado; nunca por usuario, porque el payload cacheado no contiene datos personales. Las cuentas y movimientos personales se calculan en cada petición. Con `CACHE_DEBUG_HEADER=true` la segunda lectura idéntica lleva `X-Cache: HIT`. Toda escritura que cambia un insumo invalida `rep:<hogar>` (dentro de una transacción, al cerrarla): altas, ediciones y bajas de gastos y de participaciones, altas de presupuestos, cambios de `saldos_cruzados` (liquidaciones y saldos) y altas o bajas de miembros. Si la caché está deshabilitada o falla, el reporte se calcula sin ella (nunca un error). En `analitica` el indicador `complete` se fija al calcular: un mes que cierra mientras la entrada sigue en caché conserva `complete: false` hasta que expire el TTL. Los cambios hechos fuera de la API (SQL directo, seeds) solo se ven al expirar el TTL.

### Errores

| Situación                                  | Respuesta                                                         |
| ------------------------------------------ | ----------------------------------------------------------------- |
| Sin sesión                                 | `401` (antes de validar)                                          |
| Consulta inválida o `grupo` que no es UUID | `400 invalid_request` con `details`                               |
| Sin pertenencia al hogar (exista o no)     | `403 forbidden`                                                   |
| Administrador global y hogar inexistente   | `404 not_found`                                                   |
| Más de 100000 filas de hechos              | `422 unprocessable_entity`                                        |
| Exportación: más de 5000 filas o 5 MiB     | `422 unprocessable_entity` (JSON, nunca un archivo parcial)       |
| Exportación con `HEAD` u otro método       | `405 method_not_allowed` con `Allow: GET`                         |
| Pool saturado, cerrado o hilo caído        | `503 service_unavailable` (con `Retry-After: 1` si está saturado) |
| Tarea que excede `COMPUTE_TASK_TIMEOUT_MS` | `504 gateway_timeout`                                             |
| Tarea que lanza o tarea desconocida        | `500 internal_server_error`                                       |

Ningún cuerpo, cabecera ni registro incluye la causa del error, la pila, el nombre de la tarea ni el payload.

### Índices

La migración `1793787300000-add-report-indexes` crea `ix_gastos_reporte` (índice parcial y cubriente de gastos por hogar y fecha, `WHERE eliminado_en IS NULL`) e `ix_movements_reporte` (movimientos `EXPENSE` por cuenta y fecha, cubriente); es reversible. La migración `1793787660000-movements-account-date-indexes` añade `ix_movements_account_date` (`account_id, date`) e `ix_movements_destination_date` (`destination_account_id, date`, parcial sobre las transferencias) para el reporte mensual personal; también es reversible. Con `enable_seqscan = off` y una base sembrada (y el mapa de visibilidad al día) las consultas del puerto usan el índice nuevo, sin `Seq Scan` sobre `gastos` ni `movements` (`tests/integration/explain.itest.ts`).

### Límites conocidos

- Sin inversiones en el balance ni cuentas compartidas del hogar: el patrimonio del hogar es su deuda neta entre miembros, que ya incluye los préstamos vigentes; las inversiones tienen rutas propias (`/inversiones`) pero no entran en los reportes, ni tampoco las listas de compras (`/listas-compras`).
- Sin paginación: las respuestas son agregados acotados (categorías, miembros, presupuestos del periodo, cuentas del solicitante).
- La exportación no incluye datos personales, gráficos incrustados, fuentes incrustadas (el PDF se limita a Latin-1), plantillas, otros formatos (CSV, JSON descargable), envío por correo ni generación diferida con cola. `analitica` no incluye ingresos ni series personales, metas de ahorro, el detalle de préstamos (solo su efecto en los netos), inversiones, proyecciones ni un parámetro para elegir el número de meses.
- El criterio original de `analitica` decía «reutiliza generate-monthly-report»; se reformuló a «alineado con la definición de pagado y debido»: la tarea `reports.household-distribution` aplicada por mes comparte esa definición, y el caso de uso `GenerateMonthlyReport` se retiró con el reporte mensual personal.
- **Pruebas:** `npm test` cubre el periodo, las tareas (incluida la paridad `workerpool` e `inline`), la exportación (modelo del documento, generadores, contenido contra los JSON, privacidad, caché, no bloqueo y tipos de contenido), los casos de uso, HTTP, privacidad, caché, errores del pool, OpenAPI y el smoke `e4.1`; `npm run test:integration` añade `report-data.itest.ts`, `reports.itest.ts` y `reports-cache.itest.ts` (PostgreSQL y Redis reales; se omite con aviso si Redis no responde), `reports-export.itest.ts` y los planes de `explain.itest.ts`.

## Notificaciones

Cada cambio en una liquidación avisa a la contraparte sin retrasar la respuesta HTTP: un Observer publica el evento tras el commit, un productor lo encola y un worker persiste la notificación. La bandeja es personal: el `usuario_id` sale siempre del token.

### Modelo

La tabla `notificaciones` guarda una fila por (entrada del historial, destinatario), con `UNIQUE (historial_id, usuario_id)`. Cada notificación lleva `type`, `message` (texto en español de 1 a 500 caracteres, generado solo con el tipo y el monto, sin nombres), `settlementId`, `groupId`, `actorUserId`, `amountInCents`, `read`/`readAt` y `createdAt`, que es la fecha del hecho y no la del procesamiento, de modo que la bandeja conserva el orden de los eventos aunque el worker se retrase.

| Tipo                          | Cambio de estado                                                         |
| ----------------------------- | ------------------------------------------------------------------------ |
| `SETTLEMENT_CREATED`          | `POST /liquidaciones` (`null` a `CALCULATED_PENDING`)                    |
| `SETTLEMENT_NOTIFIED`         | `CALCULATED_PENDING` a `NOTIFIED`                                        |
| `SETTLEMENT_PAYMENT_DECLARED` | `NOTIFIED` a `PAID_UNDER_REVIEW`                                         |
| `SETTLEMENT_PAYMENT_REJECTED` | `PAID_UNDER_REVIEW` a `CALCULATED_PENDING`                               |
| `SETTLEMENT_VERIFIED`         | `PAID_UNDER_REVIEW` a `VERIFIED_SETTLED`, o `POST /liquidaciones/saldar` |
| `SETTLEMENT_CANCELLED`        | cualquier estado no terminal a `CANCELLED`                               |

**Destinatarios por actor.** Reciben las partes de la liquidación (deudor y acreedor) menos quien actuó: si actúa el deudor avisa al acreedor, si actúa el acreedor avisa al deudor, y si actúa un administrador ajeno a la liquidación avisan ambas. Nunca se notifica al propio actor ni a los administradores del hogar que no participan.

### Rutas

Todas bajo `/api/v1/notificaciones`, con `Cache-Control: no-store`. Sin token o con token inválido responden `401` antes de cualquier validación; las lecturas piden `RESOURCE_READ` y las marcas `RESOURCE_WRITE_OWN` (el lector global lee pero recibe `403` al marcar). Otros métodos dan `405` con `Allow`.

| Ruta                               | Efecto                                                                                                                                                                                                                                                               |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /notificaciones`              | `200` con `{ data, page, limit, total, totalPages }`, de la más nueva a la más vieja; filtros `leida=true\|false`, `tipo`, `page`, `limit`. Un parámetro desconocido (también `userId`) o inválido da `400` con `details`. Sin notificaciones: `200` con `data: []`. |
| `GET /notificaciones/unread-count` | `200` con `{ unreadCount }` del usuario autenticado; coherente con `leida=false`. Cualquier parámetro da `400`.                                                                                                                                                      |
| `GET /notificaciones/:id`          | `200` si es propia; ajena, inexistente o id mal formado dan el mismo `404`, sin revelar si existe.                                                                                                                                                                   |
| `PATCH /notificaciones/:id/leida`  | Marca una propia como leída y responde `200` con ella (idempotente: conserva el primer `readAt`); cuerpo vacío o `{}`, cualquier clave da `400`; ajena o inexistente `404`.                                                                                          |
| `PATCH /notificaciones/leidas`     | Marca todas las no leídas del usuario y responde `200` con `{ updated }` (0 si no había); no toca las de otros.                                                                                                                                                      |

El DTO es `{ id, type, message, settlementId, groupId, actorUserId, accountId, cutOffDate, amountInCents, read, readAt, createdAt }` (los cinco campos de origen son `null` según el tipo; ver «Cortes de tarjeta»), sin el `userId` del destinatario ni el id de la entrada del historial. Orden de errores: 401, 403 (rol), 400 (consulta o cuerpo), 404 (propiedad).

### Flujo asíncrono

1. `CreateSettlement`, `SettleDebt` y `TransitionSettlement` añaden la entrada de historial dentro de su transacción y, **después** del commit, llaman a `SettlementEventPublisher.publish`. Con un rollback no se publica nada.
2. `publish` es síncrono y no espera: despacha a cada observador, absorbe sus excepciones y rechazos (los registra sin datos) y nunca altera la respuesta.
3. `QueueNotificationObserver` encola `notification.settlement` con `{ historyEntryId }` y `jobId = notif-<historyEntryId>` mediante `enqueueBestEffort`: con Redis caído o la cola colgada la respuesta es la del caso de uso y el fallo queda en `[notifications] enqueue failed name=…`, sin los datos del trabajo.
4. El handler `notification.settlement` del worker relee la entrada y la liquidación (también si fue borrada después), calcula tipo, mensaje y destinatarios e inserta todos con una sola sentencia `INSERT … ON CONFLICT DO NOTHING`. Un payload inválido o una entrada inexistente van a la DLQ sin reintento; un fallo de persistencia reintenta con espera exponencial.

**Idempotencia y entrega al menos una vez.** Repetir el trabajo (reentrega, barrido, `retryDeadLetter`) o ejecutarlo a la vez en dos workers deja exactamente una notificación por (entrada, destinatario).

### Recuperación

Entre el commit y el encolado hay un hueco inevitable (Redis caído, proceso muerto). En lugar de un outbox, un barrido idempotente busca entradas del historial sin ninguna notificación y las reencola con el mismo `jobId`: lo ejecuta `NotificationReconciler` al arrancar el proceso del worker (embebido o independiente) y cada `NOTIFICATIONS_RECONCILE_INTERVAL_MS`, sin solaparse y con registro de contadores sin ids de usuario. Solo considera entradas más viejas que `NOTIFICATIONS_RECONCILE_GRACE_SECONDS` (30 s: da tiempo al encolado normal) y más nuevas que `NOTIFICATIONS_RECONCILE_WINDOW_HOURS` (24 h), hasta `NOTIFICATIONS_RECONCILE_BATCH` por pasada. Varios workers barriendo a la vez no duplican nada (`jobId` y handler idempotente).

Se puede lanzar a mano, desde `sgfpc/`:

```bash
npm run notifications:reconcile
# {"found":2,"enqueued":2,"duplicates":0,"failed":0}
docker compose --env-file .env -f docker-compose.yml exec worker node dist/infrastructure/notifications/cli/reconcile.js
```

Imprime los contadores en JSON y sale con `0` aunque haya `failed`; sale con `1` ante configuración inválida, cola o persistencia en `memory`, o Redis o base inaccesibles.

### Worker con persistencia

El worker independiente (`npm run worker`, `dist/worker.js`, servicio `worker` de Compose) abre PostgreSQL además de Redis: sin `PERSISTENCE_DRIVER=postgres` sale con código 1, porque con memoria no compartiría estado con la API. En Compose `app` aplica las migraciones y el `worker` espera a que `app`, `postgres` y `redis` estén sanos. Con `QUEUE_DRIVER=memory` y el worker embebido (`npm run dev` sin Redis) cola, observador, handler y bandeja funcionan en el mismo proceso. Cierre ordenado: HTTP, barrido, worker, cola, Redis y persistencia.

### Límites

- **Sin entrega externa:** solo la bandeja; no hay correo, push ni SSE (el canal de «Tiempo real (WebSockets)» no transporta notificaciones), ni preferencias o silenciado.
- **Sin borrado ni retención:** no hay `DELETE` ni expiración; el tamaño crece con el historial.
- **Sin backfill:** el historial anterior a esta feature, o más viejo que `NOTIFICATIONS_RECONCILE_WINDOW_HOURS`, no genera notificaciones.
- **Ventana de recuperación:** una entrada fuera de la ventana no se recupera.
- **DLQ:** una entrada cuyo trabajo ya está en la DLQ queda como `duplicate` en el barrido; solo se recupera con `npm run queue:dlq -- retry <id>` (el `id` es `notif-<entrada>`).
- **Solo liquidaciones y cortes:** gastos, presupuestos y préstamos no generan avisos; los de cortes de tarjeta se describen en «Cortes de tarjeta».
- **Pruebas:** `npm test` es hermético (cola y worker en memoria); `npm run test:integration` añade `notifications.itest.ts` (contrato contra Postgres, migración, `EXPLAIN`), `notifications-queue.itest.ts` (Redis y Postgres reales) y `notifications-worker.itest.ts` (proceso `src/worker.ts` real).

## Eventos de dominio

Las operaciones críticas registran un evento inmutable en la misma transacción que sus cambios (patrón outbox), de modo que nunca hay un cambio sin evento ni un evento sin cambio. El registro alimenta la bitácora de auditoría con IP (ver «Bitácora de auditoría») y la proyección de lectura del resumen del hogar (ver «Proyección CQRS (resumen del hogar)»); aquí se entrega el flujo de eventos y su consulta.

### Catálogo

Cada tipo es `<agregado>.<acción>` y el agregado es el prefijo. El catálogo es cerrado: un tipo nuevo exige tocar `src/domain/domain-event-types.ts` y una migración, porque la tabla lo verifica con un `CHECK`. Una operación registra exactamente los eventos de su fila (uno por operación). Los agregados son `expense`, `participation`, `settlement`, `account`, `movement`, `installment_purchase`, `user`, `loan`, `investment`, `shopping_list`, `contact`, `personal_debt`, `household_debt`, `recurring_payment` y `user_preferences`.

| Tipo                                 | Operación                                                                                                  | `groupId` |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------- | --------- |
| `expense.created`                    | `POST /gastos`, `POST /gastos/repartir`                                                                    | hogar     |
| `expense.updated`                    | `PATCH /gastos/:id` (`payload.changed` lista los campos)                                                   | hogar     |
| `expense.deleted`                    | `DELETE /gastos/:id`                                                                                       | hogar     |
| `participation.created`              | `POST /participaciongastos`                                                                                | hogar     |
| `participation.updated`              | `PATCH /participaciongastos/:id`                                                                           | hogar     |
| `participation.deleted`              | `DELETE /participaciongastos/:id`                                                                          | hogar     |
| `settlement.created`                 | `POST /liquidacionpagos`, `POST /liquidaciones`                                                            | hogar     |
| `settlement.updated`                 | `PATCH` de notas o monto                                                                                   | hogar     |
| `settlement.deleted`                 | `DELETE` de una liquidación                                                                                | hogar     |
| `settlement.status_changed`          | toda transición de estado (`payload.fromStatus`, `toStatus`)                                               | hogar     |
| `settlement.settled`                 | `POST /liquidaciones/saldar` (`payload.remainingInCents`)                                                  | hogar     |
| `account.created`                    | `POST /accounts`                                                                                           | `null`    |
| `account.updated`                    | `PUT /accounts/:id`                                                                                        | `null`    |
| `account.deleted`                    | `DELETE /accounts/:id`                                                                                     | `null`    |
| `movement.created`                   | `POST /accounts/:accountId/movements` (una transferencia es uno solo)                                      | `null`    |
| `movement.updated`                   | `PUT /accounts/:accountId/movements/:movementId`                                                           | `null`    |
| `movement.deleted`                   | `DELETE /accounts/:accountId/movements/:movementId`                                                        | `null`    |
| `installment_purchase.created`       | `POST /compras-plazos`                                                                                     | `null`    |
| `installment_purchase.paid`          | solo histórico: ya no se emite                                                                             | `null`    |
| `installment_purchase.advanced`      | `POST /compras-plazos/:id/adelantar`, `payload.count`, `amountInCents` y `partialPaidInCents` (por monto)  | `null`    |
| `installment_purchase.cancelled`     | `POST /compras-plazos/:id/cancelar` o `POST /installment-purchases/:id/cancel` (`payload.refundedInCents`) | `null`    |
| `user.role_changed`                  | `PATCH /usuarios/:id/rol` cuando el rol cambia realmente                                                   | `null`    |
| `loan.registered`                    | `POST /prestamos`                                                                                          | hogar     |
| `loan.payment_registered`            | `POST /prestamos/:id/abonos` (`payload.remainingInCents`)                                                  | hogar     |
| `loan.liquidated`                    | `POST /prestamos/:id/liquidar`                                                                             | hogar     |
| `investment.created`                 | `POST /inversiones`                                                                                        | hogar     |
| `investment.contribution_registered` | `POST /inversiones/:id/aportes` (sin cuenta ni movimiento)                                                 | hogar     |
| `investment.return_registered`       | `POST /inversiones/:id/rendimientos`                                                                       | hogar     |
| `shopping_list.created`              | `POST /listas-compras`                                                                                     | hogar     |
| `shopping_list.item_added`           | `POST /listas-compras/:id/items`                                                                           | hogar     |
| `shopping_list.item_purchased`       | `POST /listas-compras/:id/items/:itemId/comprar` (`payload.priceInCents`)                                  | hogar     |
| `installment_purchase.charged`       | cargo automático del barrido (`payload.installmentNumber`, `automatic: true`)                              | `null`    |
| `installment_purchase.rescheduled`   | `PUT /compras-plazos/:id/fecha-asiento` (`payload.moved`, `removed`, `created`, `warnings`)                | `null`    |
| `contact.created`                    | `POST /contactos`                                                                                          | `null`    |
| `contact.updated`                    | `PATCH /contactos/:id`                                                                                     | `null`    |
| `contact.archived`                   | `POST /contactos/:id/archivar`                                                                             | `null`    |
| `contact.restored`                   | `POST /contactos/:id/restaurar`                                                                            | `null`    |
| `contact.deleted`                    | `DELETE /contactos/:id`                                                                                    | `null`    |
| `personal_debt.created`              | `POST /deudas-personales`                                                                                  | `null`    |
| `personal_debt.collected`            | `POST /deudas-personales/:id/cobros`                                                                       | `null`    |
| `personal_debt.settled`              | `POST /deudas-personales/:id/cobros` que liquida la deuda                                                  | `null`    |
| `personal_debt.cancelled`            | `POST /deudas-personales/:id/anular` y cancelar la compra a plazos                                         | `null`    |
| `personal_debt.installments_synced`  | cargo, pago o adelanto de la compra a plazos de una deuda                                                  | `null`    |
| `household_debt.created`             | `POST /deudas-hogar` (con `NEW_EXPENSE` emite antes `expense.created`)                                     | hogar     |
| `household_debt.collected`           | `POST /deudas-hogar/:id/cobros`                                                                            | hogar     |
| `household_debt.settled`             | `POST /deudas-hogar/:id/cobros` que liquida la deuda                                                       | hogar     |
| `household_debt.cancelled`           | `POST /deudas-hogar/:id/anular`                                                                            | hogar     |
| `household_debt.disputed`            | `POST /deudas-hogar/:id/disputar`                                                                          | hogar     |
| `household_debt.dispute_withdrawn`   | `POST /deudas-hogar/:id/retirar-disputa`                                                                   | hogar     |
| `household_debt.dispute_resolved`    | `POST /deudas-hogar/:id/resolver-disputa` (`payload.action`)                                               | hogar     |
| `recurring_payment.created`          | `POST /pagos-recurrentes`                                                                                  | `null`    |
| `recurring_payment.updated`          | `PUT /pagos-recurrentes/:id`                                                                               | `null`    |
| `recurring_payment.deleted`          | `DELETE /pagos-recurrentes/:id`                                                                            | `null`    |
| `user_preferences.updated`           | `PATCH /usuarios/:id/preferencias` (solo si cambia algo; `payload.changed`)                                | `null`    |

Fuera del catálogo, por decisión explícita: grupos, miembros, categorías, presupuestos, el CRUD de usuarios y el registro o inicio de sesión. Las lecturas, los intentos denegados o inválidos (`4xx`) y los cambios de rol sin efecto (mismo rol, auto-modificación, último administrador) no registran nada.

Cada evento lleva `id`, `type`, `aggregate`, `aggregateId`, `groupId`, `actorId`, `ipAddress`, `occurredAt`, `payload` (resumen del hecho) y los estados `before`/`after`. Los estados se construyen con una lista blanca de campos por agregado (fechas ISO 8601, dinero en centavos enteros), nunca llevan hash de contraseña, correo ni tokens, y se rechazan por encima de 16 KiB. La secuencia (`sequence`) no pertenece al evento: la asigna el repositorio al persistirlo.

### Contrato de entrega

- **Outbox:** la tabla `eventos_dominio` es el outbox: no hay `dispatched_at` ni proceso relay. `DomainEventRecorder.record` es la última escritura de cada operación y persiste con `IEventRepository.append` en la transacción activa; si algo falla o se revierte después, el evento desaparece con ella (en memoria por snapshot y rollback, en PostgreSQL por la misma transacción). Si el `append` falla, la operación completa se revierte y responde el error mapeado, nunca `2xx` sin evento.
- **Hook en transacción:** los `TransactionalEventSink` registrados en el recorder corren dentro de la transacción tras el `append`; si uno lanza, la operación se revierte. Por aquí escribe su entrada la bitácora de auditoría, cuyo sink `createApp` instala siempre en primer lugar.
- **Bus post-commit:** `UnitOfWork.afterCommit(hook)` ejecuta el hook solo cuando confirma la transacción exterior (una vez con transacciones anidadas; se descarta en un rollback o en un intento reintentado por serialización). `DomainEventBus` entrega así cada evento, en proceso y en orden de registro, a los manejadores suscritos; un manejador que lance o rechace no altera la respuesta ni a los demás, y el fallo se registra con `console.error` sin el contenido del evento.
- **Cursor:** la entrega es al-menos-una-vez desde la perspectiva de un consumidor: si el proceso cae entre el commit y la entrega, el consumidor se pone al día con `IEventRepository.readAfter(sequence, limit)`, que devuelve los eventos con secuencia mayor, ascendentes y acotados.
- **Orden:** `sequence` crece estrictamente en el orden de **commit** (PostgreSQL: `BIGSERIAL` más un candado asesor transaccional que `append` toma y conserva hasta el commit; por eso un lector por cursor nunca se salta una secuencia menor aún invisible). La secuencia no es contigua: los rollbacks dejan huecos.
- **Inmutabilidad:** el puerto no tiene métodos de actualización ni borrado y un trigger por fila rechaza `UPDATE` y `DELETE` en la tabla. No hay claves foráneas: el registro sobrevive al borrado de usuarios y hogares.
- **Coexistencia:** el `SettlementEventPublisher` que alimenta las notificaciones no cambia.

### Consulta

`GET /api/v1/eventos` (todo rol autenticado; sin token `401`; otros métodos `405` con `Allow: GET, HEAD`; `Cache-Control: no-store`). Responde `200` con `{ data, page, limit, total, totalPages }`; cada elemento es `{ id, sequence, type, aggregate, aggregateId, groupId, actorId, occurredAt, payload }`, sin `ipAddress`, `before` ni `after`.

| Parámetro         | Valores                                                                                         |
| ----------------- | ----------------------------------------------------------------------------------------------- |
| `tipo`            | uno del catálogo                                                                                |
| `agregado`        | `expense`, `participation`, `settlement`, `account`, `movement`, `installment_purchase`, `user` |
| `agregadoId`      | UUID del agregado                                                                               |
| `grupo`           | UUID del hogar; quien no pertenece recibe `403`, el administrador global `404` si no existe     |
| `from`, `to`      | ISO 8601 con zona; `from <= occurredAt < to` y `from < to`                                      |
| `page`, `limit`   | por defecto `1` y `20` (máximo `100`)                                                           |
| `sortBy`, `order` | `sequence` (defecto) u `occurredAt`; `desc` por defecto                                         |

Un parámetro desconocido, repetido, fuera de lista o mal formado da `400 invalid_request` con `details`. Orden de errores: 401, 403 (rol), 400, 404 (hogar).

```bash
curl -H "Authorization: Bearer $TOKEN" "http://localhost:3000/api/v1/eventos?limit=10"
curl -H "Authorization: Bearer $TOKEN" "http://localhost:3000/api/v1/eventos?tipo=expense.created&grupo=$GROUP_ID"
curl -H "Authorization: Bearer $TOKEN" "http://localhost:3000/api/v1/eventos?agregado=settlement&from=2026-11-01T00:00:00Z&to=2026-12-01T00:00:00Z&sortBy=occurredAt&order=asc"
```

### Visibilidad por hogar

Un usuario no administrador ve solo (a) los eventos cuyo `groupId` es de un hogar donde es miembro y (b) los eventos sin hogar cuyo `actorId` es él. El administrador global ve todos salvo los eventos personales de otros usuarios (agregados `account`, `movement` e `installment_purchase`), con cualquier filtro; sus propios eventos personales sí. El filtro se aplica en la consulta, así que `total` y `totalPages` cuentan solo lo visible, y un `agregadoId` ajeno devuelve una página vacía sin revelar si existe. Quien deja un hogar pierde la visibilidad de sus eventos.

### Retención

No hay purga ni expiración: el registro es solo-append y crece con la actividad. Una purga contradiría la inmutabilidad; el volumen se revisará con los datos de carga de las pruebas de rendimiento.

### Límites

- **IP del socket:** `ipAddress` es la del socket (`req.ip`, con el prefijo IPv4-mapeado normalizado), con `trust proxy` apagado por defecto: detrás de un proxy sería la del proxy hasta que se defina `TRUST_PROXY` con la cantidad exacta de saltos (ver «Proxy inverso»).
- **Cuentas, movimientos y compras a meses:** viven bajo `/api/v1` con autenticación; su actor es el usuario del token, sus eventos llevan la IP del socket de cada petición y `groupId` es `null`, por lo que solo los ve su dueño; el administrador global no ve los de otros usuarios.
- **Entrega al-menos-una-vez:** un consumidor del bus debe ser idempotente y usar el cursor para recuperarse.
- **Sin relleno histórico:** los datos anteriores a la migración no tienen eventos.
- **Sin broker externo:** el bus es en proceso; no hay CDC ni cola dedicada para eventos.
- **Pruebas:** `npm test` cubre el dominio, el recorder, el bus y los adaptadores en memoria; `npm run test:integration` añade `domain-events.itest.ts` (contrato contra PostgreSQL, trigger, orden de secuencia, rollback sin eventos huérfanos y `afterCommit`).

## Bitácora de auditoría

Cada operación crítica deja, además de su evento de dominio, una entrada de auditoría inmutable escrita en la **misma transacción**: usuario responsable, IP, marca de tiempo, entidad afectada y estados previo y posterior (RNF09). Los intentos de seguridad (inicio de sesión, registro y accesos denegados) dejan su propia entrada, escrita **fuera** de esa transacción para que persista ante fallos (ver «Intentos de seguridad»).

### Relación con los eventos

El evento (`eventos_dominio`) sigue siendo el flujo que alimenta proyecciones y que leen los miembros del hogar; la bitácora (`audit_logs`) es el registro de responsabilidad, con permiso, endpoint, trigger e índices propios y vida independiente del catálogo de eventos. `AuditLogSink` (un `TransactionalEventSink`) recibe cada evento ya persistido y escribe su entrada con `IAuditLogRepository.append` en la transacción activa; `createApp` lo instala siempre y en primer lugar (`[auditSink, ...eventSinks]`), así que un error de cableado no puede dejar una operación sin asiento. La relación es 1:1 por `eventId` (`UNIQUE`), y un tipo nuevo del catálogo queda auditado sin tocar el sink. Los casos de uso no cambian.

### Campos de la entrada

`id`, `eventId`, `action` (uno de los 37 tipos), `entity` (el agregado), `entityId`, `groupId`, `actorId`, `ipAddress`, `occurredAt`, `before` y `after`. La entrada nunca copia el `payload` del evento. `sequence` la asigna el repositorio y no es contigua (los rollbacks dejan huecos); una sola secuencia ordena las entradas de dominio y las de seguridad. Las entradas de seguridad llevan además `outcome`, `reason`, `resource` y `subject` (ver «Intentos de seguridad»).

### Lista blanca y guardia de claves sensibles

`before` y `after` salen de los snapshots con lista blanca de `src/application/event-snapshots.ts`, que es la única fuente (no hay una segunda lista). Como defensa en profundidad, `AuditEntry` rechaza con `DomainValidationError`, a cualquier profundidad, un estado con una clave cuyo nombre (sin distinguir mayúsculas) contenga `password`, `hash`, `token`, `secret`, `credential`, `authorization` o `email`, y los estados de más de 16 KiB. Un campo nuevo con uno de esos nombres haría fallar la operación (falla cerrada) y lo detecta la prueba de las 25 acciones. El snapshot de `user.role_changed` solo lleva `{ id, role }`. El texto libre (`description`, `notes`) sí llega a la bitácora, igual que ya llega por las rutas de lectura del mismo recurso.

### Atomicidad

El sink corre dentro de `unitOfWork.run`, tras el `append` del evento. Si la operación falla o se revierte después, no queda ni el evento ni la entrada; si el `append` de auditoría falla, la operación completa se revierte (cambios, evento y entrada) y responde el error mapeado, nunca `2xx` sin asiento. Los intentos denegados o inválidos (`4xx`) y las lecturas no dejan entrada **de dominio** (los denegados y los intentos de inicio de sesión y registro sí dejan la entrada de seguridad descrita abajo, que nunca crea un evento). Las pruebas concilian eventos y entradas en ambos sentidos: en memoria tras cada una de las 25 acciones y en PostgreSQL con un `LEFT JOIN` en ambos sentidos tras flujos reales y 25 transacciones concurrentes.

### Consulta

`GET /api/v1/audit-logs` es **exclusivo del Administrador de Hogar** (`audit:read`): sin token `401`, `READER` o `MEMBER` `403` (cuerpo genérico, sin revelar si hay entradas ni cuántas), otros métodos `405` con `Allow: GET, HEAD`, `Cache-Control: no-store`. El orden de evaluación es 401, 403, 400. No existe ruta de detalle por id (`GET /api/v1/audit-logs/:id` es `404`). Responde `200` con `{ data, page, limit, total, totalPages }`; cada elemento es `{ id, sequence, eventId, action, entity, entityId, groupId, actorId, ipAddress, occurredAt, before, after, outcome, reason, resource, subject }` (16 llaves; `eventId`, `entityId` y `actorId` pueden ser `null`, y en las entradas de dominio `outcome` es `"success"` y `reason`, `resource` y `subject` son `null`). El administrador **sí** ve la IP y los estados previo y posterior; `/api/v1/eventos` sigue sin exponerlos y la IP no se escribe en los registros de consola.

| Parámetro         | Valores                                                                                                                                                                                               |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `actor`           | UUID del usuario responsable                                                                                                                                                                          |
| `entidad`         | los once agregados (`expense`, `participation`, `settlement`, `account`, `movement`, `installment_purchase`, `user`, `loan`, `investment`, `shopping_list`, `contact`) o `auth`, `access`, `security` |
| `entidadId`       | UUID de la entidad afectada                                                                                                                                                                           |
| `accion`          | uno de los 37 tipos del catálogo de eventos o una de las 7 acciones de seguridad                                                                                                                      |
| `resultado`       | `success`, `failure`, `denied`, `throttled` o `suppressed` (`success` en las de dominio)                                                                                                              |
| `from`, `to`      | ISO 8601 con zona; `from <= occurredAt < to` y `from < to`                                                                                                                                            |
| `page`, `limit`   | por defecto `1` y `20` (máximo `100`)                                                                                                                                                                 |
| `sortBy`, `order` | `sequence` (defecto) u `occurredAt`; `desc` por defecto                                                                                                                                               |

Los filtros se combinan y `total` y `totalPages` cuentan el conjunto filtrado. Un parámetro desconocido, repetido, fuera de lista o mal formado da `400 invalid_request` con `details`.

```bash
curl -H "Authorization: Bearer $ADMIN_TOKEN" "http://localhost:3000/api/v1/audit-logs?limit=10"
curl -H "Authorization: Bearer $ADMIN_TOKEN" "http://localhost:3000/api/v1/audit-logs?actor=$USER_ID&entidad=expense"
curl -H "Authorization: Bearer $ADMIN_TOKEN" "http://localhost:3000/api/v1/audit-logs?accion=settlement.settled&from=2026-11-01T00:00:00Z&to=2026-12-01T00:00:00Z&sortBy=occurredAt&order=asc"
curl -H "Authorization: Bearer $ADMIN_TOKEN" "http://localhost:3000/api/v1/audit-logs?resultado=failure"
curl -H "Authorization: Bearer $ADMIN_TOKEN" "http://localhost:3000/api/v1/audit-logs?accion=access.denied&actor=$USER_ID"
```

### Intentos de seguridad

Un intento fallido o denegado no es un hecho de dominio: no cambia ningún agregado, no alimenta proyecciones y no aparece en `/api/v1/eventos`. Por eso no usa el catálogo de eventos ni el recorder; escribe directamente en `audit_logs` por `ISecurityAuditRepository` (solo `append`) y se lee por el mismo `GET /api/v1/audit-logs`.

| Acción                        | Cuándo                                                         | `outcome`    | `reason`                                                  |
| ----------------------------- | -------------------------------------------------------------- | ------------ | --------------------------------------------------------- |
| `auth.login_succeeded`        | login válido (`200`)                                           | `success`    | ninguno                                                   |
| `auth.login_failed`           | credenciales inválidas (`401`)                                 | `failure`    | `unknown_subject` o `bad_password`                        |
| `auth.login_throttled`        | umbral del límite de intentos (`429`)                          | `throttled`  | `rate_limited`                                            |
| `auth.register_succeeded`     | registro válido (`201`)                                        | `success`    | ninguno                                                   |
| `auth.register_failed`        | correo ya registrado (`409`)                                   | `failure`    | `email_taken`                                             |
| `auth.refresh_reuse_detected` | refresh token consumido reutilizado fuera de la gracia (`401`) | `failure`    | ninguno                                                   |
| `auth.refresh_throttled`      | límite de renovaciones por IP (`429`)                          | `throttled`  | `rate_limited`                                            |
| `access.denied`               | cualquier `403`                                                | `denied`     | `insufficient_role`, `not_owner_or_member`, `policy_rule` |
| `security.audit_suppressed`   | marcador de una ráfaga acotada                                 | `suppressed` | `burst_key` o `burst_ip`                                  |

Cada entrada lleva `ipAddress` (la del socket), `occurredAt` y el `actorId` cuando existe. En `access.denied`, `resource` es el método y la **plantilla** de la ruta (`GET /api/v1/gastos/:id`, nunca la URL cruda ni la consulta) y `entityId` el último UUID de la ruta. Los `400` de validación, los `401` de rutas protegidas (sin token, token inválido o expirado), los `404`, `405` y `422` no se registran: no tienen actor fiable y cualquiera puede generarlos sin coste.

**Identificación pseudónima.** El correo y la contraseña nunca se guardan, registran ni devuelven. Para correlacionar intentos contra un mismo correo, `subject` guarda `hex(HMAC-SHA256(clave, correo normalizado))` truncado a 16 caracteres hexadecimales (el correo en minúsculas y sin espacios laterales). La clave es `AUDIT_SUBJECT_KEY` (opcional, 16 caracteres como mínimo) y, si falta, se deriva del secreto de firma con separación de dominio; sin ninguno (pruebas) es aleatoria por instancia. Es un pseudónimo, no anonimato: con la clave se puede comprobar si un correo concreto intentó entrar; sin ella no se recupera. Rotar la clave (o `JWT_SECRET` cuando se deriva de él) rompe la correlación con las filas previas. Si el correo corresponde a un usuario, el `bad_password` guarda también su `actorId`.

**El cliente no ve la distinción de motivos.** `unknown_subject` y `bad_password` solo los lee el administrador; la respuesta `401` (estado, cuerpo y cabeceras) es idéntica y el coste de verificación sigue igualado con el hash señuelo. Un `403` al propio `/audit-logs` no revela su contenido ni su conteo.

**Escritura fuera de la transacción de negocio.** La entrada se escribe con su propia conexión y confirmación (PostgreSQL) o en un almacén fuera del snapshot (memoria), nunca dentro de la unidad de trabajo de la operación. Motivo: una entrada dentro de la transacción se revertiría junto con ella y justo ese es el caso que hay que conservar. Un `403` ocurrido dentro de una operación se escribe después de su rollback. Esto no toca la atomicidad evento y asiento de las operaciones críticas: una entrada de seguridad no tiene `eventId`, no crea eventos y no se concilia con ellos.

**Si la traza falla.** Es de mejor esfuerzo: si la escritura falla o excede 2 s, la respuesta original (`401`, `403`, `429`, `200`, `201`, `409`) no cambia, nunca pasa a `500` ni se cuelga, y sale una línea JSON `security_audit_write_failed` en consola (`at`, `action`, `outcome`, `reason`, `actorId` y el nombre del error; sin IP, sujeto, correo ni cuerpo). La decisión de acceso se toma antes de registrar, así que un fallo de la traza no concede ni retira acceso. Coste: durante una caída de la base de auditoría faltan filas.

**Acotamiento ante ráfagas.** Un limitador en proceso (ventana fija de 60 s, sin E/S) acota las filas: 5 por clave (acción, IP, principal, recurso), 30 por IP y 300 globales por ventana, contando los marcadores. La primera entrada suprimida por clave o por IP produce un único marcador `security.audit_suppressed` (con la acción suprimida en `resource`); agotado el tope global no se escribe nada y sale una sola línea de consola por ventana. Es una pérdida deliberada de detalle bajo ataque a cambio de acotar el crecimiento (a lo sumo unas 430 000 filas al día por proceso). El limitador no altera la respuesta ni el límite de intentos de login (que conserva su `429` y `Retry-After`); los topes por defecto están por encima de los de este (5 por correo e IP y 20 por IP), así que sin ráfaga no se suprime ningún fallo real. Su estado tiene tamaño acotado (10 000 claves).

**Lo que ve el administrador:** acción, resultado, motivo exacto, IP, instante, actor (id interno), plantilla de ruta, UUID del recurso y la huella del sujeto. **No** ve ni se guarda: contraseñas, correos, tokens, cabeceras, cuerpos, cadena de consulta, URL cruda ni `User-Agent`. Los `CHECK` de la tabla (`sujeto` de 16 hexadecimales, `recurso` sin `?`, espacios ni `@`) lo impiden también en la base.

### Inmutabilidad

- **Puerto:** `IAuditLogRepository` solo declara `append` y `search`; no hay `update`, `delete`, `save` ni `remove`.
- **Memoria:** cada entrada almacenada y devuelta está congelada (`Object.freeze`); mutarla lanza `TypeError` en modo estricto. Las entradas de dominio participan en el snapshot y rollback de la unidad de trabajo; las de seguridad no, y el contador de secuencia tampoco se restaura (como un `BIGSERIAL`).
- **PostgreSQL:** la tabla `audit_logs` (migraciones `create-audit-logs` y `add-security-audit-to-audit-logs`) lleva `evento_id` único, `CHECK` de acción, entidad, resultado, forma y texto, estados, índices por actor, entidad, acción, fecha y resultado, y un trigger `BEFORE UPDATE OR DELETE ... FOR EACH ROW` que rechaza cualquier `UPDATE` o `DELETE` con `restrict_violation` y el mensaje `audit_logs es append-only`, por SQL directo o desde el repositorio, también sobre las filas de seguridad. No tiene claves foráneas: la bitácora sobrevive al borrado de usuarios, hogares y eventos.
- **Orden:** `sequence` de las entradas de dominio crece en el orden de commit, porque la entrada se inserta mientras la transacción conserva el candado asesor del `append` de eventos; las de seguridad toman su `sequence` al insertarse (sin candado) y pueden intercalarse entre dos de dominio.

### Retención

No hay purga, expiración ni anonimización: es un registro inmutable (RNF09) y crece sin límite con la actividad. El índice por `occurredAt` permite un particionado o archivado futuro sin cambiar el contrato; el volumen se revisará con los datos de carga de las pruebas de rendimiento.

### Límites

- **IP del socket:** `ipAddress` es la de `req.ip` con `trust proxy` apagado por defecto; detrás de un proxy sería la del proxy hasta que se defina `TRUST_PROXY` (ver «Proxy inverso»).
- **Actor de cuentas y compras a meses:** `/api/v1/accounts…` y la cancelación de compras a meses autentican, así que su actor es el usuario del token y se distinguen por su IP de socket.
- **Administrador global:** `HOUSEHOLD_ADMIN` es un rol global y ve la bitácora de todos los hogares, pero nunca las entradas de dominio de cuentas, movimientos y compras a plazos (`account`, `movement`, `installment_purchase`) de otros usuarios, con ningún filtro; sus propias entradas y las de seguridad sí. No hay visibilidad por hogar.
- **Intentos de seguridad:** no hay `401` de rutas protegidas; la IP es la del socket (detrás de un proxy sería la del proxy); el limitador es por proceso (con varias instancias el tope efectivo es por instancia); no hay cadena de hashes, purga, TTL ni particionado, así que el crecimiento está acotado pero la tabla no se depura.
- **Lo que no cubre la inmutabilidad:** `TRUNCATE` (que las pruebas usan para limpiar), `ALTER TABLE ... DISABLE TRIGGER`, `DROP TRIGGER`, otro DDL o un superusuario. No hay cadena de hashes ni firma. Recomendación de despliegue: un rol de aplicación sin `TRUNCATE` ni DDL sobre la tabla.
- **Supresión de datos personales:** la bitácora conserva `actorId` de usuarios borrados (sin clave foránea); es deliberado y no se implementa anonimización.
- **Sin relleno histórico:** los eventos anteriores a la migración no tienen entrada.
- **Alcance:** solo las operaciones críticas del catálogo; grupos, miembros, categorías, presupuestos, el CRUD de usuarios, las lecturas y los `401` de rutas protegidas no se auditan en la bitácora; el inicio de sesión, el registro y los `403` sí (ver «Intentos de seguridad»).
- **Pruebas:** `npm test` cubre la entidad, el sink, el adaptador en memoria, la atomicidad y el endpoint; `npm run test:integration` añade `audit-logs.itest.ts` y `security-audit.itest.ts` (contrato contra PostgreSQL, trigger, rollback sin huérfanos, conciliación, concurrencia, ráfagas y HTTP real).

## Proyección CQRS (resumen del hogar)

Segregación básica de comandos y consultas: el **modelo de escritura** (casos de uso transaccionales sobre `gastos`, `liquidaciones` y `saldos_cruzados`, que además graban su evento) no cambia, y la lectura del resumen sale de un **modelo proyectado** aparte, derivado solo de los eventos de dominio (RNF09, RF41-RF42).

### Modelo de lectura y por qué no incluye saldos

Tres tablas propias, sin claves foráneas: `proy_gastos` y `proy_liquidaciones` (una fila por entidad con solo ids, importe, categoría, pagador, fecha y estado; nunca descripciones ni notas) y `proyecciones_checkpoint` (posición en el log). El resumen de un hogar es: gasto total y conteo, gasto por categoría y por pagador, y liquidaciones por estado con las pendientes (`CALCULATED_PENDING`, `NOTIFIED`, `PAID_UNDER_REVIEW`). **No incluye saldos netos por miembro**: el reparto de un gasto se crea, reemplaza y borra sin eventos `participation.*` y `expense.created` no lo lleva, así que los saldos no se pueden derivar de los eventos; ya existen en `GET /grupos/:id/balances` (`saldos_cruzados`, mantenidos en la misma transacción de escritura). Solo se proyectan los eventos `expense.*` y `settlement.*` con hogar; el resto se ignora, pero el checkpoint avanza sobre ellos.

### Flujo

```
transacción de escritura (evento) -- commit --> DomainEventBus --> runner.handle() = «despertar» (no espera)
runner.catchUp(): lock + checkpoint -> IEventRepository.readAfter(cp, N) -> proyectar -> avanzar checkpoint (un lote = una transacción)
GET /grupos/:id/resumen -> authorizeInGroup -> checkpoint + una sentencia por tabla -> DTO
```

El bus **solo despierta** al runner (`HouseholdProjectionRunner`): el estado se deriva siempre del log, en orden de `sequence`, por `readAfter` con el checkpoint persistido. Por eso una entrega duplicada, desordenada o perdida no puede contar dos veces ni saltarse un evento. Los despertares simultáneos se coalescen (una ejecución en curso y, a lo sumo, una pendiente); en PostgreSQL un candado asesor transaccional por proyección (`7_300_301`) serializa los lotes entre instancias y procesos. `server.ts` arranca el runner tras `listen` (puesta al día inicial en segundo plano; un fallo se registra y no tumba el arranque), un temporizador de seguridad lo despierta cada `PROJECTION_CATCHUP_INTERVAL_MS` y el apagado lo detiene antes de cerrar la base. `createApp` lo suscribe una sola vez, aunque se inyecte uno.

### Idempotencia

Cada fila guarda la `ultima_seq` del evento que la escribió y un evento con `sequence` menor o igual no la modifica (no resucita una fila eliminada ni revierte un estado más nuevo). El avance del checkpoint y los cambios del lote se confirman o se revierten juntos y el checkpoint nunca retrocede salvo en una reconstrucción. Aplicar dos veces un evento o un lote deja el mismo estado.

### Consistencia eventual: qué garantiza y qué no

La proyección es **eventualmente consistente**.

**Garantiza:**

1. Orden: los eventos se aplican por `sequence` ascendente y por entidad gana siempre la mayor.
2. Efecto una vez por evento, aunque haya reintentos, entregas duplicadas o reprocesos.
3. Convergencia tras reinicios, fallos y entregas perdidas (en el peor caso, un intervalo del temporizador).
4. Determinismo: `rebuild()` reproduce el estado incremental.
5. Lecturas sin lotes parciales ni sumas incoherentes (`sum(byCategory) == sum(byPayer) == total` en cada lectura).
6. Aislamiento: un fallo de la proyección nunca altera el resultado de una escritura.

**No garantiza:** lectura de lo escrito (un `GET` inmediato a un `2xx` puede no reflejarlo), igualdad instantánea con el modelo de escritura ni datos anteriores a la migración de eventos. La respuesta lo declara con `consistency: { mode: "eventual", stale }`: `stale` es `true` si hay eventos posteriores al checkpoint (cota conservadora, puede serlo por actividad de otros hogares) y `false` solo cuando el checkpoint alcanza el último evento.

### Consulta

`GET /api/v1/grupos/:id/resumen` (`RESOURCE_READ`) responde `200 { data: { groupId, expenses: { count, totalInCents, byCategory, byPayer }, settlements: { pendingCount, pendingInCents, byStatus }, consistency } }` con importes en centavos enteros, `byCategory` y `byPayer` ordenados por total descendente e id ascendente, los cinco estados siempre presentes y `Cache-Control: no-store`; sin `ipAddress`, descripciones ni notas. Un hogar sin actividad responde con ceros. Otros métodos dan `405` con `Allow: GET, HEAD` y `HEAD` da `200` sin cuerpo. Un miembro o lector solo ve su hogar (`403` en otro, igual exista o no); el administrador global ve cualquier hogar y recibe `404` si no existe; un id mal formado se trata como hogar inexistente. El orden de evaluación es 401, 403, 400 y 403/404.

| Parámetro    | Valores                                                                                 |
| ------------ | --------------------------------------------------------------------------------------- |
| `from`, `to` | ISO 8601 con zona; `from <= fecha del gasto < to` y `from < to`; acotan solo `expenses` |

Las liquidaciones son el estado vigente y no se filtran por fecha. Un parámetro desconocido, repetido o mal formado da `400 invalid_request` con `details`.

```bash
curl -H "Authorization: Bearer $TOKEN" "http://localhost:3000/api/v1/grupos/$GROUP_ID/resumen"
curl -H "Authorization: Bearer $TOKEN" "http://localhost:3000/api/v1/grupos/$GROUP_ID/resumen?from=2026-11-01T00:00:00Z&to=2026-12-01T00:00:00Z"
```

### Reconstrucción

`npm run projections:rebuild` (necesita `PERSISTENCE_DRIVER=postgres`) borra la proyección y su checkpoint y reaplica todo el log desde `sequence 0` en una sola transacción: un lector ve el estado previo o el nuevo completo, nunca uno a medias. Imprime los eventos aplicados y el checkpoint final y sale con `0`; configuración inválida, persistencia en memoria o base inaccesible dan `1` sin efectos. También está disponible por API programática (`HouseholdProjectionRunner.rebuild()`); no hay endpoint HTTP.

**Úsala cuando** las tablas de proyección se hayan perdido o desfasado, o tras vaciar `eventos_dominio`. Aviso: si se vacía `eventos_dominio` con `TRUNCATE ... RESTART IDENTITY` sin vaciar `proyecciones_checkpoint`, la proyección ignora los eventos nuevos hasta que su `sequence` supere el checkpoint viejo; el remedio es `npm run projections:rebuild`. Las pruebas de integración vacían las tres tablas juntas.

### Configuración

| Variable                         | Defecto | Descripción                                                              |
| -------------------------------- | ------- | ------------------------------------------------------------------------ |
| `PROJECTION_CATCHUP_INTERVAL_MS` | `30000` | Temporizador de seguridad que pone al día la proyección (1000 a 3600000) |
| `PROJECTION_BATCH_SIZE`          | `200`   | Eventos por lote, una transacción cada uno (1 a 1000)                    |

### Límites conocidos

- **Sin relleno histórico:** la proyección refleja lo ocurrido desde la migración de eventos; un gasto anterior que no se vuelva a tocar no aparece, y uno que se actualice o borre sí (el evento trae el estado completo).
- **Un evento corrupto detiene la proyección** en ese punto, sin saltarlo: el lote se revierte, se registra la secuencia y el tipo (nunca el estado) y la respuesta muestra `stale: true` hasta que se corrija.
- **`stale` conservador:** es global y puede ser `true` por eventos de otros hogares.
- **Reconstrucción en una transacción:** para un log muy grande es una transacción larga; tablas sombra con cambio atómico se pospone hasta que el volumen lo pida.
- **Sin broker externo ni cola nueva:** el log, el bus en proceso y el cursor bastan; no hay CDC.
- **Pruebas:** `npm test` cubre el proyector, el runner, la idempotencia, la reconstrucción, el endpoint y la consistencia contra un oráculo independiente (escenario determinista y secuencia con semilla fija); `npm run test:integration` añade `household-projection.itest.ts` y `household-summary-consistency.itest.ts` contra PostgreSQL (puesta al día, idempotencia, reconstrucción, dos runners concurrentes, lector con invariante de sumas y plano de consulta).

## Tiempo real (WebSockets)

Un canal WebSocket de solo servidor a cliente en `GET /api/v1/ws`, sobre el mismo servidor HTTP y puerto, entrega en vivo los cambios del hogar a los clientes con el canal abierto. No escribe nada (los mensajes del cliente se ignoran) y no cambia la respuesta ni la latencia de ninguna operación HTTP: la entrega ocurre después del commit, a través del bus de eventos de dominio (ver «Eventos de dominio»), y un fallo al entregar nunca la afecta. Con `WS_ENABLED=false` el servidor arranca sin canal y un `Upgrade` recibe `404`.

### Conexión y autenticación

El JWT se verifica antes de completar el `Upgrade` con el mismo criterio que HTTP (firma, expiración, lista negra de `POST /auth/logout`, usuario existente). Se acepta por el subprotocolo `Sec-WebSocket-Protocol: bearer, <jwt>` (navegador) o por `Authorization: Bearer <jwt>` (Node, k6, curl). **No** se acepta en la query string (`?token=` da `401`): quedaría en los logs de proxies y en el historial. La respuesta negocia solo `bearer`, nunca devuelve el token, y el token no se escribe en ningún log.

```js
// Navegador
const socket = new WebSocket("wss://api.example.com/api/v1/ws", ["bearer", accessToken]);
socket.onmessage = (event) => console.log(JSON.parse(event.data));
```

```js
// Node (paquete ws)
import { WebSocket } from "ws";
const socket = new WebSocket("ws://localhost:3000/api/v1/ws", { headers: { authorization: `Bearer ${accessToken}` } });
socket.on("message", (data) => console.log(JSON.parse(data.toString())));
```

| Situación                                                         | Respuesta                      |
| ----------------------------------------------------------------- | ------------------------------ |
| `Upgrade` a otra ruta, o canal deshabilitado                      | `404` y el socket se cierra    |
| Petición HTTP normal a `/api/v1/ws` (sin `Upgrade`)               | `426` con el envelope de error |
| Token ausente, inválido, expirado, revocado o usuario inexistente | `401` sin detalle del motivo   |
| `WS_ALLOWED_ORIGINS` configurada y `Origin` ausente o no listado  | `403`                          |
| Más conexiones del usuario que `WS_MAX_CONNECTIONS_PER_USER`      | `429`                          |

Los rechazos usan el envelope uniforme de error (`{ "error": { "code", "message" } }`). `426` y `429` reutilizan los códigos `invalid_request` y `too_many_requests` del catálogo cerrado.

### Mensajes

Al abrirse el canal el servidor envía `{"type":"connection.ready","data":{"userId","heartbeatIntervalMs"}}`. Cada evento de negocio es un único mensaje de texto JSON `{ id, type, occurredAt, groupId, data }`: `id` es el del evento de dominio de origen, `occurredAt` va en ISO 8601 y `groupId` es el UUID del hogar o `null` en los eventos personales. `data` nunca lleva IP, `before`/`after` ni más claves que las de la tabla.

| `type`                                                    | Cuándo                                                                                                                                                                                  | `data`                                                                                | Destinatarios                 |
| --------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- | ----------------------------- |
| `expense.created`                                         | Se crea un gasto en el hogar                                                                                                                                                            | `expenseId`, `categoryId`, `amountInCents`, `paidBy`, `participantCount`              | Miembros con el canal abierto |
| `balance.changed`                                         | Un gasto (crear, editar, borrar), una participación (crear, editar, borrar), una liquidación saldada o verificada o un préstamo (registrar, abonar, liquidar) cambia el balance cruzado | `cause` (tipo del evento de origen), sin importes: consulta `GET /grupos/:id/balance` | Miembros con el canal abierto |
| `budget.exceeded`                                         | Un gasto creado o editado hace que el acumulado de la categoría pase de no superar a superar el límite de un presupuesto cuyo periodo contiene la fecha del gasto                       | `budgetId`, `categoryId`, `limitAmountInCents`, `spentAmountInCents`                  | Miembros con el canal abierto |
| `installment.created`, `.paid`, `.advanced`, `.cancelled` | Se crea, paga, adelanta o cancela una compra a meses                                                                                                                                    | `purchaseId`, `accountId`, `paidInstallments`, `totalInstallments`                    | Solo el dueño de la cuenta    |

- **Pertenencia al emitir, no al conectar:** el hogar se consulta en cada entrega. Un miembro retirado deja de recibir sin reconectar; uno agregado después de conectar recibe desde ese momento. El administrador global recibe únicamente lo de sus propios hogares y sus eventos personales (más estricto que `GET /eventos`).
- **Derivados y efímeros:** `balance.changed` y `budget.exceeded` no se persisten ni son tipos de evento de dominio. Una operación produce a lo sumo un `balance.changed` por conexión y `expense.created` lo acompaña con el mismo `id`. `budget.exceeded` no se envía si el gasto solo iguala el límite, si ya lo superaba antes, ni si el gasto cae fuera del periodo o es de otra categoría; solo se calcula si hay un miembro del hogar con el canal abierto. Dos gastos simultáneos que crucen el límite juntos pueden producir cero o dos avisos: el dato fiable es `GET /presupuestos` y el reporte de presupuesto contra real.
- **Sin reenvío:** lo que ocurre sin conexión no se reenvía. Tras reconectar, el cliente se pone al día con `GET /eventos` (cursor y filtros propios).

### Heartbeat, cierre y límites

| Código de cierre | Motivo                                                                       |
| ---------------- | ---------------------------------------------------------------------------- |
| `1001`           | Apagado del servidor (SIGTERM/SIGINT): se cierran antes que el servidor HTTP |
| `1003`           | El cliente envió un mensaje binario                                          |
| `1009`           | El cliente envió un mensaje de más de 1 KiB                                  |
| `1013`           | Cliente lento: el envío pendiente superó `WS_MAX_BUFFERED_BYTES`             |
| `4401`           | El token expiró con el canal abierto o se revocó con `POST /auth/logout`     |

- **Heartbeat:** el servidor envía `ping` cada `WS_HEARTBEAT_INTERVAL_MS` (30 s por defecto) y termina la conexión que no respondió `pong` al ciclo siguiente (peor caso: dos intervalos); los clientes WebSocket responden `pong` solos. Un solo temporizador recorre todas las conexiones y no mantiene vivo el proceso.
- **Solo se emite a conexiones abiertas:** una conexión que se cierra durante la entrega se omite sin afectar a las demás.
- **Un proceso:** el hub vive en memoria y se alimenta del bus en proceso. Con `npm run cluster` o varias réplicas solo recibe el cliente cuyo canal está en el proceso que atendió la escritura; el worker de la cola no emite eventos de negocio, así que el despliegue Docker (app + worker) funciona. Compartir eventos entre procesos (Redis pub/sub) queda como mejora futura.
- **Verificación:** `npm run smoke:realtime` (con el servidor levantado; `BASE_URL` o `PORT` eligen el destino) registra tres usuarios, conecta, crea un gasto y comprueba `expense.created` y `balance.changed` para los miembros, nada para el ajeno y el rechazo sin token. Sale con código distinto de 0 ante cualquier fallo. OpenAPI documenta el handshake en `GET /ws` (etiqueta «Tiempo real»); la colección Postman no lo incluye porque no abre WebSockets.

## Rendimiento de consultas

Los listados (`/gastos`, `/liquidaciones` y los demás de la búsqueda paginada) se miden con datos sintéticos a escala, planes `EXPLAIN ANALYZE` y una carga HTTP reproducible. Nada de esto entra en `npm test`, en `./init.sh` ni en `dist/`: son scripts de `scripts/perf/` que corren con `tsx`.

### Cómo reproducirlo

Requiere PostgreSQL (`npm run db:up`) y, para los escenarios D y E, Redis (`npm run redis:up`).

```bash
export PERF_USER_PASSWORD=<una contraseña solo para esta base>
npm run perf:seed -- --profile standard          # carga determinista, 1-2 min
npm run perf:explain -- --profile standard --label after   # perf/reports/after.txt y after.md
npm run perf:load -- --label after --assert      # perf/reports/after-load.md; termina con código 1 si se incumple un umbral
npm run perf:index-experiment                    # perf/reports/index-decision.md
```

- **Base aislada:** `PERF_DATABASE_URL` (defecto `postgres://postgres:postgrespassword@localhost:5432/backend_perf`). Los scripts rechazan antes de conectar cualquier base cuyo nombre no cumpla `^[a-z0-9_]+_(perf|test)$`, crean la base si falta y aplican las migraciones. `perf:seed` vacía las tablas de datos (`TRUNCATE ... RESTART IDENTITY CASCADE`) y las vuelve a cargar: es idempotente y nunca toca `DATABASE_URL`.
- **Perfiles:** `ci` (60 000 gastos, 20 000 liquidaciones, 120 000 participaciones, 40 hogares y 100 usuarios; lo usan las pruebas de integración), `standard` (300 000 gastos, 100 000 liquidaciones, 900 000 participaciones, 200 hogares de 10 miembros y 2 000 usuarios) y `large` (1 500 000 gastos, opcional). Un hogar «caliente» concentra el 20 % de gastos y liquidaciones, el 10 % de las filas está borrado lógicamente y las fechas cubren 36 meses. Sin `random()`: la misma entrada produce los mismos identificadores y el mismo contenido.
- **Variables:** `PERF_USER_PASSWORD` (obligatoria; no hay valor por defecto), `PERF_DATABASE_URL`, `PERF_SEED` (semilla de las URLs de carga, defecto 1), `PERF_LATENCY_BUDGET_MS` (solo sube el umbral de la prueba automática, 50-2000), `PERF_BUDGETS_LATENCY_MS` (umbral de la prueba de presupuestos, entero de 50 a 2000, por defecto 2000), `PERF_REDIS_URL`, `PERF_REDIS_STOP` y `PERF_REDIS_START` (cómo se detiene y reinicia Redis en el escenario E; por defecto `docker compose stop redis` y `start redis`).
- **Catálogo:** `scripts/perf/query-catalog.ts` define las consultas medidas (Q1-Q12) como llamadas a los puertos de repositorio, en la primera página, una intermedia y la peor permitida (`page=10000`, `limit=100`), sobre el hogar caliente y uno promedio. El plan se toma de la sentencia SQL que emite el adaptador, no de una copia escrita a mano.
- **Escenarios de carga:** A sin caché; B caché fría (solo LRU, todas las lecturas fallan la caché); C caché caliente con LRU; D caché caliente con Redis real; E Redis detenido a mitad de la pasada (sin 5xx). Concurrencia 10 por defecto (`--concurrency`), 50 peticiones de calentamiento descartadas, URLs deterministas por semilla. El script verifica `services.cache` de `/api/v1/health` (A `disabled`, B y C `degraded`, D `up`) y aborta si no coincide. Sin Redis alcanzable, D y E se omiten con aviso explícito.
- **Leer un plan:** cada nodo muestra el tipo de acceso (`Index Scan`, `Bitmap Heap Scan`, `Seq Scan`), el índice, las filas reales/estimadas y, en `Sort`, el método (`top-N heapsort` frente a `external merge`). `shared hit`/`read` son bloques de 8 kB leídos de la caché de PostgreSQL o del disco; un plan barato lee pocos bloques.

### Resultados (perfil `standard`)

Equipo: AMD Ryzen 7 7730U (16 hilos), 29 GB, PostgreSQL 16.15, Node v26.10.0, concurrencia 10, 200 URLs distintas. Las cifras no son transferibles entre equipos. «Antes» es el código previo al ayudante `pageWithTotal`; no hubo cambios de índices, de modo que los planes son idénticos y lo único que cambia es el número de sentencias.

| Consulta (hogar caliente)               | Acceso                                                    |      Ejecución |     Bloques | Sort (filas) |
| --------------------------------------- | --------------------------------------------------------- | -------------: | ----------: | -----------: |
| Q1 gastos, página 1, datos              | Index Scan `ix_gastos_grupo_fecha` + Incremental Sort     |        0,07 ms |          28 |           23 |
| Q1 gastos, página 1, conteo             | Seq Scan paralelo de `gastos`                             |        17,6 ms |       6 123 |            - |
| Q1 gastos, página 10 000, datos         | Bitmap Heap Scan + Sort `external merge`                  |        61,8 ms |       6 237 |       54 003 |
| Q2 gastos por mes, datos / conteo       | `ix_gastos_grupo_fecha`                                   | 0,06 / 0,94 ms |  28 / 1 673 |           23 |
| Q3 gastos por categoría, datos / conteo | `ix_gastos_grupo_fecha` / `ix_gastos_categoria_id`        | 0,14 / 4,96 ms | 487 / 6 127 |           21 |
| Q6 liquidaciones, página 1, datos       | Bitmap Heap Scan `ix_liquidaciones_grupo_id` + Sort top-N |         7,4 ms |       1 978 |       17 999 |
| Q7 liquidaciones pendientes, datos      | igual que Q6                                              |         6,1 ms |       1 978 |       10 729 |
| Q9 participaciones de un lote de gastos | `uq_participaciones_gasto_gasto_usuario`                  |        0,18 ms |         322 |            - |

Informes completos y versionados: `perf/reports/before.txt` y `perf/reports/after.txt` (planes; también en `.md`), `perf/reports/before-load.md` y `perf/reports/after-load.md` (carga HTTP) y `perf/reports/index-decision.md` (decisión de índices).

Fragmentos de plan (`perf/reports/after.txt`):

```text
Q1-expenses-default-hot-p1 [data]   Limit > Incremental Sort > Index Scan gastos idx ix_gastos_grupo_fecha
Q1-expenses-default-hot-p1 [count]  Aggregate > Gather > Aggregate > Seq Scan gastos   rows 54003/22582
Q6-settlements-default-hot-p1       Limit > Sort [top-N heapsort] > Bitmap Heap Scan liquidaciones > Bitmap Index Scan ix_liquidaciones_grupo_id
Q1-expenses-default-hot-worst       Limit rows 0 > Sort [external merge] rows 54003 > Bitmap Heap Scan gastos
```

Latencia HTTP (`perf/reports/before-load.md` frente a `after-load.md`; p50 / p95 / p99 en ms y peticiones por segundo):

| Escenario            | Listado       | Antes                       | Después                     |
| -------------------- | ------------- | --------------------------- | --------------------------- |
| A sin caché          | gastos        | 27,4 / 97,3 / 150,2 (246/s) | 26,9 / 98,7 / 150,7 (247/s) |
| A sin caché          | liquidaciones | 24,6 / 35,4 / 41,1 (472/s)  | 23,2 / 34,8 / 39,2 (488/s)  |
| C caché LRU caliente | gastos        | 15,5 / 25,4 / 27,4 (610/s)  | 15,2 / 23,8 / 27,6 (633/s)  |
| C caché LRU caliente | liquidaciones | 10,5 / 13,2 / 14,1 (948/s)  | 9,9 / 13,1 / 15,1 (972/s)   |
| D caché con Redis    | gastos        | 18,2 / 26,7 / 28,1 (558/s)  | 18,5 / 24,4 / 26,3 (564/s)  |
| D caché con Redis    | liquidaciones | 12,3 / 15,7 / 18,6 (798/s)  | 10,4 / 14,2 / 15,1 (933/s)  |

B (caché fría) y E (Redis detenido) están en los informes completos: todos los escenarios terminan con 0 errores y p95 por debajo de 200 ms; los aciertos de C y D son del 100 % y B queda por debajo del 5 %. La diferencia entre «antes» y «después» está dentro del ruido de medición: `pageWithTotal` ahorra el conteo solo en páginas parciales, que son pocas en el conjunto de URLs de carga. La caché sí reduce la mediana a la mitad o menos.

### Decisión de índices

`perf:index-experiment` evalúa en una copia de la base los candidatos acotados (índices parciales sobre `eliminado_en IS NULL` con orden `fecha DESC, seq DESC` para gastos, y `(grupo_id, estado, creado_en, seq)` y `(grupo_id, creado_en, seq)` para liquidaciones) con una regla mecánica: la consulta de datos de su familia debe superar 25 ms, o un `Sort` de más de 10 000 filas, o 5 000 bloques en la línea base, **y** el candidato debe reducir la mediana un 40 % (o eliminar el `Sort`) y ser elegido por el planificador, **y** una inserción de 20 000 filas no puede costar más de un 25 % extra. Resultado en `perf/reports/index-decision.md`: **ningún candidato se adopta y no hay migración nueva**. C1 y C4 no cambian el plan de la peor página (el `OFFSET` obliga a leer todas las filas del hogar de todos modos) y C3 no elimina el `Sort`; C2 reduce un 88 % una consulta que ya tarda 0,5 ms, por debajo de los umbrales. Los índices de la migración de gastos y liquidaciones se conservan sin cambios. Después se añadió `ix_gastos_reporte` (parcial y cubriente, ver «Reportes»): como las búsquedas también filtran `eliminado_en IS NULL`, el planificador puede elegirlo en lugar de `ix_gastos_grupo_fecha`, y el catálogo de planes acepta cualquiera de los dos.

### Presupuestos y búsqueda de categorías

`tests/integration/budgets-latency.itest.ts` siembra por SQL 6 000 presupuestos en 64 hogares (un hogar concentra una quinta parte) y 1 200 categorías sobre una base de pruebas, y mide por HTTP cada combinación de filtro y orden de `GET /presupuestos` (solo hogar, `categoria`, `mes`, `categoria` y `mes`, cada `sortBy` en ambas direcciones, página 2, última y vacía; 16 por cada uno de los dos hogares, el pesado y uno promedio) y de `GET /categoriagastos?q=` (6 combinaciones). Límite del criterio de aceptación: p95 < 2 000 ms (`PERF_BUDGETS_LATENCY_MS`); el objetivo interno heredado sigue siendo 200 ms. Medido en la ejecución de cierre (15 repeticiones por combinación tras 3 de calentamiento, PostgreSQL 16 local): **peor p95 de presupuestos 10,7 ms y de categorías 13,0 ms**. El plan con `enable_seqscan = off` usa `ix_presupuestos_grupo_periodo` (o `ix_presupuestos_categoria_id` si se filtra por categoría, más selectivo) y nunca un `Seq Scan` sobre `presupuestos`; una página parcial se resuelve con una sola sentencia (sin `COUNT`). La búsqueda `q` recorre el catálogo con `ILIKE` (un `Seq Scan` aceptable en una tabla pequeña; no se añade `pg_trgm`).

### Límites conocidos

- **`OFFSET` profundo:** `MAX_LIMIT = 100` y `MAX_PAGE = 10 000` no cambian. El coste de una página lejana está acotado por las filas del hogar (no por el desplazamiento pedido): en el hogar caliente la peor página lee unas 54 000 filas y tarda unos 60 ms; fuera de rango responde 200 vacío con el `total` correcto. Para recorridos profundos conviene filtrar con `mes`, `from`/`to` o `categoria`, y la caché (TTL de 60 s) absorbe las repeticiones.
- **Conteo en el hogar caliente:** con 54 000 filas el planificador elige un `Seq Scan` paralelo para el conteo (17 ms). El candidato C1 lo lleva a un `Index Only Scan` de unos 5 ms, pero la regla de adopción solo mide la consulta de datos; si se quiere, es una decisión aparte con su migración.
- **Ordenar por columnas sin índice dedicado** (`amountInCents`, `createdAt`) recorre todo el hogar (unos 20 ms en el hogar caliente); se descartó un índice por columna de orden porque multiplica el coste de escritura. Los listados de usuarios y de participaciones por hogar ordenan sin índice dedicado o con un `hash join` (14 ms con 40 hogares): se documentan en el catálogo como exentos de la prueba de plan.
- **Coste de escritura:** cada índice nuevo añadiría un 4-9 % a una inserción masiva de 20 000 filas (mediana de 3); ese margen es el que la regla de adopción deja abierto.
- **Memoria del LRU:** acotada por `CACHE_LRU_MAX_ENTRIES` (500 por defecto) y por `CACHE_MAX_ENTRY_BYTES`.
- **Pruebas automáticas:** `tests/integration/query-plans.itest.ts` (plan por defecto sin `Seq Scan` en las tablas de datos y con el índice esperado, sobre el perfil `ci`), `query-count.itest.ts` (sentencias por petición independientes del tamaño de página), `pagination-total.itest.ts` (conteos y paridad de `total`) y `query-latency.itest.ts` (p95 < 200 ms a nivel de repositorio y HTTP, con y sin caché; `PERF_LATENCY_BUDGET_MS` solo sube el umbral).

## Architecture

Clean Architecture with 4 layers:

```
src/
├── domain/            # Entities, value objects, enums, errors, repository interfaces
├── application/       # Use cases with dependency injection, request context, unit of work
├── infrastructure/
│   ├── connections/   # Singleton handles, Redis client and its config
│   ├── memory/        # In-memory adapters + snapshot unit of work
│   ├── postgres/      # TypeORM schemas, migrations, repositories (PERSISTENCE_DRIVER=postgres)
│   └── security/      # bcrypt password hasher, JWT token service
└── presentation/      # Express app, routes, controllers, serializers, validation
```

Correspondencia de la estructura modular: controladores en `presentation/controllers`, rutas en `presentation/routes`, servicios en `application/use-cases` (más los puertos de `application/` y `infrastructure/security`), modelos en `domain/entities` y `infrastructure/postgres/schemas`, y middlewares en `presentation/{authenticate,route-access,error-handlers,request-validation,method-not-allowed}.ts` y `src/middlewares`.

### Diagrama de contenedores (C4 nivel 2)

El cliente consume una API Express. Los adaptadores HTTP invocan los casos de uso, que acceden
a los datos solo por puertos de repositorio: en memoria por defecto y PostgreSQL con
`PERSISTENCE_DRIVER=postgres`. Redis da caché de lectura, cola de trabajos y límites de uso;
un worker (embebido o independiente) procesa avisos y barridos; los WebSockets notifican eventos
a los miembros del hogar.

```mermaid
C4Container
    title Finanzas personales y compartidas — contenedores
    Person(cliente, "Cliente", "Postman o navegador; HTTP y WebSocket")
    Container_Boundary(api, "API Express (Node.js + TypeScript)") {
        Container(http, "Adaptadores HTTP y WebSocket", "src/presentation", "Rutas y controllers /api/v1 con helmet, cors, compression y validación Zod")
        Container(usecases, "Casos de uso", "src/application", "Cuentas, movimientos, MSI, hogares, gastos, deudas, préstamos, inversiones, presupuestos y reportes")
        Container(repos, "Repositorios", "src/infrastructure", "Adaptadores en memoria o PostgreSQL con UnitOfWork")
    }
    Container(worker, "Worker", "BullMQ", "Avisos de corte, cobro de parcialidades y trabajos en segundo plano")
    ContainerDb_Ext(postgres, "PostgreSQL", "TypeORM + migraciones", "Persistencia con PERSISTENCE_DRIVER=postgres")
    ContainerDb_Ext(redis, "Redis", "Caché, cola y límites", "La API sigue respondiendo con PostgreSQL si Redis no está disponible")
    Rel(cliente, http, "HTTP/JSON y WebSocket")
    Rel(http, usecases, "invoca")
    Rel(usecases, repos, "puertos I*Repository")
    Rel(repos, postgres, "SQL")
    Rel(usecases, redis, "caché y cola")
    Rel(worker, redis, "consume trabajos")
    Rel(worker, postgres, "SQL")
```

### Domain layer

- **Entities:** User, Account, Movement, Group, GroupMembership, ExpenseCategory, Expense,
  ExpenseParticipation, SettlementPayment, SettlementTransition, InstallmentPurchase, Loan, LoanPayment, ShoppingList, Budget,
  Investment
- **Value objects:** Money (integer cents), Email
- **Enums:** AccountType, MovementType, GroupRole, MovementCategory, LoanStatus,
  ShoppingListStatus, InvestmentStatus
- **Errors:** DomainError hierarchy (NegativeBalanceError, CreditLimitExceededError, etc.)
- **Repository interfaces:** un puerto `I*Repository` por entidad (IUserRepository, IAccountRepository, etc.)

### Application layer

- **Auth:** RegisterUser, LoginUser, GetCurrentUser
- **Accounts:** CreateAccount, ListAccounts, GetAccount, UpdateAccount, DeleteAccount,
  RegisterMovement, ListAccountMovements, GetMovement, UpdateMovement, DeleteMovement,
  GetAccountSummary
- **Groups:** CreateGroup, AddMemberToGroup, RemoveMemberFromGroup, UpdateGroup,
  CreateExpense, CalculateGroupBalance, GetGroupLedger
- **Debt simplification:** SimplifyDebts
- **Guards:** requireGroupAdmin (only group admins edit the group, remove members or create investments)
- **Installments:** CreateInstallmentPurchase, PayInstallment, AdvanceInstallments,
  CancelInstallmentPurchase (heredados) y los cableados a HTTP CreateInstallmentPurchaseForOwner, PayInstallmentForOwner, AdvanceInstallmentsForOwner, GetInstallmentPurchase, ListInstallmentPurchases
- **Loans:** RegisterLoan, LiquidateLoan (heredados) y los cableados a HTTP RegisterLoanForGroup, RegisterLoanPaymentForGroup, LiquidateLoanForGroup, GetLoan, ListLoans, ListLoanPayments
- **Shopping lists:** los cableados a HTTP CreateShoppingListForGroup, AddShoppingListItem, PurchaseShoppingListItem, GetShoppingList, ListShoppingLists, ListShoppingListItems
- **Budgets:** CreateBudget, ListBudgets
- **Investments:** CreateInvestment (heredado) y los cableados a HTTP CreateInvestmentForGroup, RegisterContributionForGroup, RegisterInvestmentReturn, GetInvestment, ListInvestments, ListInvestmentContributions, ListInvestmentReturns
- **Reports:** GetBalanceReport, GetDistributionReport, GetBudgetReport, GetAnalyticsReport, ExportExecutiveReport y GetMonthlyReport (agregación pura en `monthly-aggregation.ts`)

### Rutas heredadas

- `GET /api/movements/export` entrega el CSV semilla fijo de las primeras semanas; no refleja los datos creados por la API actual (los reportes reales están en `/api/v1/reportes`).
- Cuentas, movimientos y compras a plazos viven bajo `/api/v1`, exigen token y pertenecen al usuario autenticado; las rutas antiguas `/api/accounts` y `/api/installment-purchases` responden `404`.

## Base de datos (PostgreSQL)

El valor por defecto de `PERSISTENCE_DRIVER` es `memory`: `npm run dev` no necesita base de datos. PostgreSQL es opcional y se activa con `PERSISTENCE_DRIVER=postgres`. El esquema lo gestionan migraciones versionadas (TypeORM no sincroniza el esquema en ningún entorno de la aplicación).

Secuencia de desarrollo:

```bash
npm run db:up        # levanta postgres:16-alpine con la base backend_db
cp .env.example .env # y editar: PERSISTENCE_DRIVER=postgres; SEED_DEMO_PASSWORD es obligatoria para sembrar
npm run db:migrate   # aplica las migraciones pendientes
npm run db:seed      # crea el usuario demo y un administrador de desarrollo
npm run dev
```

| Comando               | Descripción                                                                                                                                         |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run db:migrate`  | Aplica las migraciones pendientes bajo un candado consultivo (un solo migrador a la vez)                                                            |
| `npm run db:rollback` | Revierte la última migración (una por invocación); solo en desarrollo                                                                               |
| `npm run db:status`   | Lista las migraciones con `[x]` aplicada y `[ ]` pendiente, sin modificar la base                                                                   |
| `npm run db:seed`     | Siembra `demo@zephyrus.test` (`MEMBER`) y `admin@zephyrus.test` (`HOUSEHOLD_ADMIN`); idempotente, requiere `SEED_DEMO_PASSWORD`, solo en desarrollo |
| `npm run db:down`     | Detiene el contenedor sin borrar el volumen                                                                                                         |

Los comandos leen `DATABASE_URL`, `DATABASE_POOL_MAX` y `DATABASE_CONNECT_TIMEOUT_MS` aunque `PERSISTENCE_DRIVER` sea `memory`. El CLI no crea bases de datos: `backend_db` la crea el compose.

Política de despliegue:

- La aplicación **verifica** al arrancar que no haya migraciones pendientes y, si las hay, sale con código 1 sin escuchar; **nunca** ejecuta migraciones. Las migraciones son un paso previo del despliegue: `npm run build`, luego `node dist/infrastructure/postgres/cli/db.js migrate` con las variables de entorno del despliegue, y después se arranca la versión nueva.
- `rollback` y `seed` se rechazan siempre con `NODE_ENV=production`. Un fallo de migración es atómico (la base queda como estaba) y se corrige con una migración nueva o restaurando una copia.
- Una migración aplicada no se edita: todo cambio de esquema llega como migración nueva, registrada al final de `src/infrastructure/postgres/migrations/index.ts`, con `up` y `down`.

### Credenciales de usuario

Las contraseñas se guardan como hash **bcrypt** (`$2b$<costo>$…`, 60 caracteres con sal aleatoria) en `users.password_hash`; nunca en claro. La contraseña se normaliza a NFKC y bcrypt solo procesa 72 bytes, así que una contraseña de más de 72 bytes (tras normalizar) se **rechaza** antes de hashear en lugar de truncarse en silencio. La verificación nunca lanza: ante un hash de formato desconocido o con un costo fuera de 4 a 15 devuelve «no coincide» tras comparar contra un hash señuelo, para no abrir un canal de tiempo.

| Variable             | Defecto | Rango        | Descripción                                                                                                                           |
| -------------------- | ------- | ------------ | ------------------------------------------------------------------------------------------------------------------------------------- |
| `PASSWORD_HASH_COST` | `12`    | 12 a 15      | Costo de bcrypt; cada incremento duplica el tiempo (el 12 tarda unas 4 veces lo que el 10)                                            |
| `SEED_DEMO_PASSWORD` | ninguno | 1 a 72 bytes | Contraseña del usuario demo y del administrador de desarrollo; obligatoria para `npm run db:seed`, sin valor por defecto en el código |

El suelo de 12 lo exige RNF-21; el inicio de sesión tarda del orden de 250 a 350 ms por intento (mídelo en tu equipo). Los usuarios con un hash de costo 10 siguen entrando y migran a 12 en su siguiente inicio de sesión correcto. Si el costo configurado cambia, los hashes anteriores siguen siendo válidos y se reescriben (rehash) en el siguiente inicio de sesión correcto, por mejor esfuerzo: un fallo al reescribir no invalida el inicio de sesión. Las variables `PASSWORD_HASH_MEMORY_KIB`, `PASSWORD_HASH_TIME_COST` y `PASSWORD_HASH_PARALLELISM` de la versión anterior ya no existen y se ignoran. Los usuarios de desarrollo creados con aquel algoritmo no pueden iniciar sesión: ejecuta de nuevo `npm run db:seed` (reconcilia al demo y al administrador) o regístralos otra vez. El `.env.example` trae un valor de `SEED_DEMO_PASSWORD` solo para desarrollo; no lo reutilices en otro entorno.

El paquete `bcrypt` es un módulo nativo con binarios precompilados para Linux, macOS y Windows; en otras plataformas se compila al instalar y requiere `python3`, `make` y un compilador de C++. Los casos de uso `RegisterUser` y `LoginUser` lo usan a través de `/api/v1/auth/register` y `/api/v1/auth/login`.

### Protección contra fuerza bruta

`POST /api/v1/auth/login` cuenta los intentos **fallidos** (credenciales erróneas, exista o no el correo) con dos contadores de ventana fija anclada al primer fallo:

| Variable                          | Defecto | Rango      | Contador                                   |
| --------------------------------- | ------- | ---------- | ------------------------------------------ |
| `LOGIN_RATE_LIMIT_MAX`            | `5`     | 1 a 100    | fallos por (correo normalizado, IP)        |
| `LOGIN_RATE_LIMIT_IP_MAX`         | `20`    | 1 a 1000   | fallos por IP, con cualquier correo        |
| `LOGIN_RATE_LIMIT_WINDOW_SECONDS` | `900`   | 10 a 86400 | duración de la ventana de ambos contadores |

Al alcanzar cualquiera de los dos umbrales, los intentos siguientes se rechazan con `429`, cabecera `Retry-After` (segundos enteros hasta que termina la ventana del contador que bloquea; el mayor si bloquean ambos), `Cache-Control: no-store` y el cuerpo `{ "error": { "code": "too_many_requests", "message": "Too many login attempts. Try again later." } }`, idéntico para correos existentes e inexistentes. El rechazo ocurre **antes** de consultar usuarios y de verificar la contraseña, así que también bloquea la contraseña correcta durante la ventana. Un inicio de sesión correcto borra el contador (correo, IP) pero no el de la IP; los cuerpos inválidos (`400`/`422`) y los errores de infraestructura no cuentan. No hay interruptor para desactivar el límite; `/auth/register` no está limitado.

- **Almacén.** Con `REDIS_URL` y Redis disponible, los contadores viven en Redis con un script Lua por operación (incremento y expiración atómicos), bajo el prefijo `auth:login:` y con claves que son un digest SHA-256 truncado: nunca contienen el correo ni la IP. Sin Redis, con Redis caído o lento, se usan contadores en memoria (acotados a 10 000 claves) sin devolver 5xx. Al conmutar entre almacenes los contadores no se migran (empieza una ventana nueva), de modo que una caída de Redis a mitad de ventana puede dar hasta dos ventanas de intentos. Con `PERSISTENCE_DRIVER=memory` en modo `cluster` cada _worker_ cuenta por separado.
- **IP.** Se usa la dirección del socket (`req.ip`); `trust proxy` está apagado por defecto porque permitiría falsificar `X-Forwarded-For` y evadir el límite; se activa solo con `TRUST_PROXY` (ver «Proxy inverso»).
- **Carrera.** Las ráfagas paralelas pueden superar el umbral en unos pocos intentos antes de que el contador converja.
- **Reintentos de login.** Más de 5 logins fallidos consecutivos contra el **mismo** proceso o Redis en menos de 15 minutos dan `429` en esa ruta. Se resuelve esperando la ventana, reiniciando la API (contadores en memoria) o borrando solo las claves propias (`redis-cli --scan --pattern 'auth:login:*'` y `DEL`; nunca `FLUSHDB`). `LOGIN_RATE_LIMIT_MAX` permite subir el umbral en entornos de evaluación.

### Endurecimiento HTTP y freno de login

**Límite de cuerpo.** `express.json` corre con un límite explícito de **100 KiB (102 400 bytes)**, configurable con `HTTP_BODY_LIMIT_BYTES` (entero de 1024 a 10485760; un valor fuera de rango o no entero aborta el arranque con un mensaje que nombra la variable). Un cuerpo JSON mayor responde `413` con `{ "error": { "code": "payload_too_large", "message": "The request body is too large." } }`, sin `details` y sin eco del contenido; uno de exactamente el límite se acepta. El `413` es el mismo en cualquier método con cuerpo y en cualquier ruta, existente o no, con o sin token: el análisis del cuerpo ocurre **antes** de autenticar, por lo que un anónimo con un cuerpo enorme recibe `413` y no `401`. Se aplica a `Content-Length`, a `Transfer-Encoding: chunked` y al contenido ya descomprimido de `Content-Encoding: gzip` (una bomba de compresión pequeña también da `413`). Un cuerpo declarado mayor que el límite se descarta sin almacenarse, pero el servidor lo lee hasta el final antes de responder. `400` por JSON malformado y `415` por codificación no soportada no cambian. El límite cubre también las dos rutas `/api/*` conservadas.

**Cabeceras.** Toda respuesta, también las de error (`4xx`, `413`, `429`, `5xx`) y el preflight CORS, lleva `X-Content-Type-Options: nosniff` y `X-Frame-Options: DENY`, y la política `Content-Security-Policy` usa `frame-ancestors 'none'` para que ambos mecanismos no se contradigan; ninguna lleva `X-Powered-By`. Consecuencia: ni la API ni la documentación pueden incrustarse en un `iframe`; Swagger UI se abre en su propia pestaña. El resto de cabeceras de `helmet` (HSTS, COOP, CORP, etc.) mantiene sus valores por omisión.

**Freno de login.** Ver «Protección contra fuerza bruta» para el detalle de almacenes. Resumen de la semántica:

| Variable                          | Defecto  | Rango           | Efecto                                                        |
| --------------------------------- | -------- | --------------- | ------------------------------------------------------------- |
| `LOGIN_RATE_LIMIT_MAX`            | `5`      | 1 a 100         | Fallos por (correo normalizado, IP) antes de bloquear         |
| `LOGIN_RATE_LIMIT_IP_MAX`         | `20`     | 1 a 1000        | Fallos por IP con cualquier correo                            |
| `LOGIN_RATE_LIMIT_WINDOW_SECONDS` | `900`    | 10 a 86400      | Ventana fija, anclada al primer fallo, y duración del bloqueo |
| `HTTP_BODY_LIMIT_BYTES`           | `102400` | 1024 a 10485760 | Límite del cuerpo JSON                                        |

- Del sexto fallo del mismo (correo, IP) en la ventana en adelante, `429 too_many_requests` con `Retry-After` (entero, segundos restantes) y `Cache-Control: no-store`, incluso con la contraseña correcta y sin consultar usuarios ni ejecutar bcrypt.
- Un inicio de sesión correcto reinicia el contador del par: cuatro fallos, un éxito y cuatro fallos no bloquean. Los `400` de validación no cuentan.
- El bloqueo es temporal y de ventana fija: los intentos bloqueados no lo prolongan, `Retry-After` decrece y al expirar la ventana (TTL real de la clave en Redis) el siguiente login correcto da `200` con el contador a cero.
- La clave es el par (correo en minúsculas y sin espacios, IP del socket): otro correo desde la misma IP, o el mismo correo desde otra IP, no queda bloqueado (mientras no se alcance el tope por IP). `X-Forwarded-For` y similares se ignoran.
- Con Redis caído el login sigue funcionando y el respaldo en memoria sigue contando.

Límites conocidos: `trust proxy` está apagado por defecto, así que tras un proxy inverso sin `TRUST_PROXY` todos los clientes comparten la IP del proxy y el tope por IP puede bloquear a todos; sin Redis el contador vive en cada instancia y se pierde al reiniciar; las dos rutas `/api/*` conservadas solo reciben el límite de cuerpo y las cabeceras, no el freno de login (no autentican con contraseña); y el bloqueo de login se verifica con las pruebas propias (`tests/http-hardening-login.test.ts`, `tests/integration/login-rate-limit.itest.ts` y `tests/e5-1-http-hardening-smoke.test.ts`).

### Tokens de acceso (JWT)

La API firma tokens de acceso **JWT con HS256** (librería `jose`, versión exacta) y los verifica en cada petición protegida. El token solo identifica al usuario (`sub`) y acota su vida; la existencia del usuario y su rol global se leen de la base en cada petición, de modo que eliminar o degradar a un usuario surte efecto de inmediato. La renovación sin volver a iniciar sesión se hace con el refresh token (ver «Sesión renovable»). Con `NODE_ENV=production` el servidor **no arranca** sin `JWT_SECRET` válido (sale con código 1 sin abrir la base ni escuchar); fuera de producción, si se omite, usa un secreto de desarrollo público y lo avisa en el arranque. Los mensajes de error nombran la variable pero nunca muestran su valor.

| Variable                      | Defecto                                   | Rango                                                   | Descripción                                                                                                                                               |
| ----------------------------- | ----------------------------------------- | ------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `JWT_SECRET`                  | secreto de desarrollo fuera de producción | 32 a 256 bytes con `NODE_ENV=production`; 1 a 256 fuera | Secreto de firma, sin espacios en los extremos. Con `NODE_ENV=production` es obligatorio, mide al menos 32 bytes y no puede llevar el prefijo `dev-only-` |
| `JWT_SECRET_PREVIOUS`         | ausente                                   | mismas reglas que `JWT_SECRET`                          | Secreto anterior, solo para verificar durante una rotación; distinto de `JWT_SECRET`                                                                      |
| `JWT_EXPIRES_IN`              | `1h`                                      | `1m` a `24h`                                            | Vida del token como `<entero><s\|m\|h\|d>`; un número sin unidad se rechaza                                                                               |
| `JWT_CLOCK_TOLERANCE_SECONDS` | `5`                                       | 0 a 60                                                  | Tolerancia de reloj al comprobar `exp` e `iat`                                                                                                            |

En producción genera el secreto con `openssl rand -base64 48` y guárdalo en el gestor de secretos del despliegue; el valor de `.env.example` es solo de desarrollo.

**Advertencia de despliegue**: todo despliegue debe fijar `NODE_ENV=production` y un `JWT_SECRET` propio de al menos 32 bytes. Sin ello el servidor firma con el secreto de desarrollo, que es público, y cualquiera podría forjar tokens. Fuera de producción, un secreto corto (menos de 32 bytes) es válido pero débil y el arranque lo avisa (`shorter than 32 bytes`). El log de arranque de un despliegue correcto no debe mostrar ningún `WARNING`.

**Rotación de `JWT_SECRET`**: (1) genera un secreto nuevo; (2) despliega con `JWT_SECRET` nuevo y `JWT_SECRET_PREVIOUS` con el anterior (los tokens viejos siguen siendo válidos, los nuevos se firman con el nuevo; los reinicios de _workers_ o instancias pueden ser escalonados); (3) espera `JWT_EXPIRES_IN` (como máximo 24 h) y retira `JWT_SECRET_PREVIOUS`. Si el secreto se filtró, no uses `JWT_SECRET_PREVIOUS`: rota sin él, lo que cierra todas las sesiones.

**Rutas públicas y protegidas**: todo lo que cuelga de `/api/v1` está protegido por defecto con `Authorization: Bearer <token>`; sin token válido la respuesta es siempre el mismo `401` (incluso para rutas inexistentes) con `WWW-Authenticate: Bearer`. Las rutas públicas son una lista explícita (`createPublicRouter`) y las protegidas se registran con `createProtectedRouter`. Fuera de `/api/v1` solo quedan `GET /api/health` y `GET /api/movements/export`, públicas.

### Cierre de sesión y revocación de tokens

`POST /api/v1/auth/logout` revoca el token con el que se llama (solo su `jti`; los demás tokens del mismo usuario siguen valiendo) y responde `204` sin cuerpo y con `Cache-Control: no-store`. Es idempotente: repetirlo con un token ya revocado, de forma secuencial o simultánea, vuelve a dar `204`. Acepta cuerpo ausente o `{}`; cualquier campo o parámetro de consulta da `400`. Un token ausente, mal formado, manipulado, con `alg: none`, expirado o de un usuario eliminado da `401`. A partir del logout, cualquier ruta protegida responde `401` con el mismo cuerpo y `WWW-Authenticate: Bearer` que un token inválido (la respuesta no dice que el token fue revocado).

```bash
curl -s -o /dev/null -w '%{http_code}\n' -X POST $BASE/api/v1/auth/logout -H "Authorization: Bearer $TOKEN"   # 204
curl -s -o /dev/null -w '%{http_code}\n' $BASE/api/v1/auth/me -H "Authorization: Bearer $TOKEN"               # 401
curl -s -o /dev/null -w '%{http_code}\n' -X POST $BASE/api/v1/auth/logout -H "Authorization: Bearer $TOKEN"   # 204
```

- **Lista negra.** Con `REDIS_URL`, la revocación es la clave `auth:revoked:<jti>` (solo el `jti`: nunca el token, el `sub` ni el secreto), escrita de forma atómica con `SET ... NX PX`. Su TTL es la vida restante del token más `JWT_CLOCK_TOLERANCE_SECONDS`, de modo que nunca caduca antes que el token ni lo sobrevive más que esa tolerancia; si el token ya no sería aceptado no se escribe nada. `NX` conserva la primera revocación. No hay variables de entorno nuevas.
- **Orden de comprobación.** Forma y firma, `alg` (solo HS256), `typ`, `iss`, `aud` y `exp` → lista negra → usuario. La lista nunca se consulta para un token que no supera la verificación y nunca se escribe un `jti` que no venga de un token verificado, así que nadie puede revocar sesiones ajenas. La única excepción es `POST /auth/logout`, que omite la lista para que repetirlo siga dando `204`.
- **Redis caído: fail-open con log.** Si Redis no está disponible (conexión caída, tiempo agotado o respuesta inesperada), la comprobación se considera «no revocado» y la petición procede; el logout responde `204` igualmente. Se emite una línea JSON por `console.warn` con `{ "at", "event": "token_revocation_unavailable", "operation": "check" | "revoke", "reason": "down" | "timeout" | "error" }`: la de `check` una vez por episodio de caída y la de `revoke` en cada revocación no persistida; al volver Redis se emite `{ "event": "token_revocation_recovered" }`. El log nunca contiene token, `jti`, `sub`, correo ni valores de Redis.
- **Respaldo en memoria.** Además de Redis, cada proceso guarda una lista negra en memoria (con TTL, purga de vencidos y tope de 10 000 entradas). Sin `REDIS_URL` es la única lista. Con Redis configurado, una revocación hecha durante una caída se guarda en esa memoria y sigue siendo efectiva en ese proceso incluso después de que Redis se recupere.
- **Límites.** El logout cierra la sesión presentada y su familia de refresh tokens (ver «Sesión renovable»), no «todas las sesiones» del usuario. Una revocación hecha durante una caída de Redis solo vale en el proceso que la recibió: otras instancias, y ese mismo token tras reiniciar el proceso, vuelven a aceptarlo hasta que expire (máximo `JWT_EXPIRES_IN`, 24 h). Sin `REDIS_URL` la lista se pierde al reiniciar y cada _worker_ de `cluster` tiene la suya. Si el Redis compartido con la caché usa una política de evicción `allkeys-*`, una clave de revocación podría desalojarse antes de su TTL: usa `volatile-*` o un Redis dedicado si la revocación es crítica. Cada petición autenticada hace un viaje a Redis (un script `EXISTS`); con Redis lento el tope es `REDIS_COMMAND_TIMEOUT_MS` (300 ms por defecto). El logout no escribe en la bitácora de auditoría.

### Sesión renovable (refresh token)

`register` y `login` devuelven, además del access token (vida `JWT_EXPIRES_IN`), un **refresh token** opaco de 43 caracteres (`refreshToken`) y `refreshExpiresIn` (segundos hasta que vence). El servidor solo guarda su hash SHA-256 en la tabla `sesiones_refresco`; el token en claro nunca se registra ni se audita.

- **Renovar.** `POST /api/v1/auth/refresh-token` con `{ "refreshToken": "..." }` (o la cookie `zx_refresh`; si llegan los dos responde `400`) canjea el token por un access token y un refresh token **nuevos**. Cada refresh token sirve una sola vez (rotación). La renovación relee al usuario: el rol vigente viaja en la respuesta y un usuario borrado recibe `401`.
- **Vida.** La inactividad máxima es `REFRESH_TOKEN_IDLE_TTL` (7 d, deslizante) y la vida absoluta `REFRESH_TOKEN_ABSOLUTE_TTL` (30 d desde el inicio de la sesión); el vencimiento de cada token es el menor de ambos.
- **Reutilización.** Presentar un refresh token ya consumido pasada la gracia (`REFRESH_REUSE_GRACE_SECONDS`, 10 s) se trata como robo: se revoca **toda la familia** de la sesión y el último access token emitido, y responde `401` (indistinguible de un token desconocido o vencido). Dentro de la gracia responde `409` sin revocar: es la carrera legítima de dos pestañas; el cliente debe esperar y usar el token que ganó. La reutilización queda en la bitácora de seguridad como `auth.refresh_reuse_detected` (resultado `failure`, con el dueño de la familia).
- **Límite.** Los rechazos (`401`) cuentan por IP: al llegar a `REFRESH_RATE_LIMIT_MAX` en `REFRESH_RATE_LIMIT_WINDOW_SECONDS` responde `429` con `Retry-After` y deja `auth.refresh_throttled` (resultado `throttled`, motivo `rate_limited`). Ni los `400` ni los `409` cuentan. Si Redis cae el límite degrada a no limitar (fail-open) con aviso en el log.
- **Orden de respuestas.** `400` (forma) → `429` → `401` o `409`. Solo `POST` (otros métodos: `405` con `Allow`) y respuestas con `Cache-Control: no-store`.
- **Cerrar sesión.** `POST /api/v1/auth/logout` sigue revocando el access token presentado y, si trae `{ "refreshToken" }` o la cookie, también toda la familia de ese refresh token (solo si es del mismo usuario; uno ajeno se ignora). `POST /api/v1/auth/refresh-token/revoke` revoca la familia sin access token y responde siempre `204` si la forma es válida, exista o no el token. Ambos son idempotentes. Revocar la familia veta además su último access token (`TokenRevocationStore`); si Redis no responde el access vive como máximo `JWT_EXPIRES_IN` (ventana residual documentada).
- **Tope de sesiones.** Al abrir una sesión nueva por encima de `REFRESH_MAX_SESSIONS_PER_USER` se revoca la más antigua (motivo `evicted`).
- **Transporte.** Por defecto el token viaja en el cuerpo (Postman, k6, scripts). Con `"refreshTransport": "cookie"` en `register` o `login` viaja solo en la cookie `zx_refresh=<token>; HttpOnly; SameSite=Strict; Path=/api/v1/auth; Max-Age=<s>` (más `Secure` con `REFRESH_COOKIE_SECURE`, por defecto activo en producción) y el JSON omite `refreshToken`. Una cookie con forma inválida da `400`, y cookie y token en el cuerpo a la vez también. **Defensa CSRF:** con la cookie presente, `refresh-token`, `refresh-token/revoke` y `logout` exigen `Content-Type: application/json` (aunque el cuerpo sea `{}`); cualquier otro tipo, o la cookie sin `Content-Type`, responde `415` antes de leer el token y sin rotar ni revocar nada. Sin cookie, un `Content-Type` distinto de JSON también da `415`; sin tipo de contenido y sin token, la renovación da `400`. A eso se suman `SameSite=Strict`, `Path=/api/v1/auth` y CORS sin credenciales por defecto.
- **CORS con credenciales.** Desactivado por defecto. Con `CORS_ALLOW_CREDENTIALS=true` la API emite `Access-Control-Allow-Credentials: true` solo cuando `Origin` es exactamente `CORS_ORIGIN` y este no es `*`.
- **Mantenimiento.** La purga oportunista borra hasta 50 filas vencidas del propio usuario al abrir o renovar una sesión; `npm run sessions:purge` (necesita `PERSISTENCE_DRIVER=postgres`) borra por lotes de 500 todo lo vencido e imprime `{"command":"sessions:purge","deleted":N}`. Es idempotente y se puede programar con cron.
- **Contrato para el frontend.** Login y registro con `refreshTransport: "cookie"`: el refresh token nunca pasa por JavaScript. El access token vive en `sessionStorage` (`zx.session`); ante un `401` o al vencer `expiresAt` se llama `POST /auth/refresh-token` con cuerpo `{}` (JSON obligatorio) y la cookie, con **una sola renovación a la vez por pestaña** (single-flight) y un único reintento de la petición original. Ante `409` se espera ~1 s y se reintenta una vez (la cookie ya rotada); ante `401` se cierra la sesión local. Al recargar sin access se intenta renovar (la respuesta trae `user`, sin `GET /auth/me`). Logout: `POST /auth/logout` con el Bearer si aún sirve y siempre `POST /auth/refresh-token/revoke` para cerrar la familia aunque el access haya vencido. Mismo origen por el proxy de desarrollo; si es cross-origin: `CORS_ORIGIN` exacto, `CORS_ALLOW_CREDENTIALS=true` y `withCredentials: true`. Sin navegador (Postman, k6, scripts) se usa el transporte `body`.
- **Borrado de usuario.** `DELETE /usuarios/:id` elimina también sus sesiones renovables (y la base lo garantiza con `ON DELETE CASCADE`).

```bash
SESSION=$(curl -s -X POST $BASE/api/v1/auth/login -H 'content-type: application/json' \
  -d '{"email":"ana@example.com","password":"Clave1234"}')
REFRESH=$(echo "$SESSION" | node -p "JSON.parse(require('fs').readFileSync(0,'utf8')).refreshToken")
curl -s -X POST $BASE/api/v1/auth/refresh-token -H 'content-type: application/json' \
  -d "{\"refreshToken\":\"$REFRESH\"}"                      # 200 con tokens nuevos
curl -s -o /dev/null -w '%{http_code}\n' -X POST $BASE/api/v1/auth/refresh-token \
  -H 'content-type: application/json' -d "{\"refreshToken\":\"$REFRESH\"}"   # 409 si es inmediato; 401 pasados 10 s
```

## Modelo de datos

Las entidades de negocio de los hogares viven en tablas con nombres en español (`users`, `accounts`, `movements` e `installment_purchases` conservan los suyos). Todas las migraciones son reversibles y toda clave foránea es `ON DELETE RESTRICT ON UPDATE NO ACTION`, salvo las de `sesiones_refresco`: su `user_id` es `ON DELETE CASCADE` (borrar al usuario elimina sus sesiones renovables) y `parent_id` es `ON DELETE SET NULL`. En el resto no hay cascadas, así que quien borra un padre elimina antes a sus hijos dentro de una `UnitOfWork`.

| Tabla                    | Entidad                  | Clave y relaciones                                                                                                                                                                                                                                                                                                               |
| ------------------------ | ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `grupos_hogar`           | `Group`                  | `id`; `creado_por` → `users`                                                                                                                                                                                                                                                                                                     |
| `miembros_grupo`         | `GroupMembership`        | `(grupo_id, usuario_id)` compuesta; → `grupos_hogar`, → `users`; `rol` = `GroupRole`                                                                                                                                                                                                                                             |
| `categorias_gasto`       | `ExpenseCategory`        | `id`; nombre único sin distinguir mayúsculas                                                                                                                                                                                                                                                                                     |
| `gastos`                 | `Expense`                | `id`; → `grupos_hogar`, `pagado_por` → `users`, → `categorias_gasto`; `monto_centavos` > 0                                                                                                                                                                                                                                       |
| `participaciones_gasto`  | `ExpenseParticipation`   | `id`; → `gastos`, → `users`; `monto_centavos` >= 0; un participante activo por gasto                                                                                                                                                                                                                                             |
| `liquidaciones`          | `SettlementPayment`      | `id`; → `grupos_hogar`, `de_usuario_id` y `para_usuario_id` → `users` (distintos); `estado` de cinco valores                                                                                                                                                                                                                     |
| `presupuestos`           | `Budget`                 | `id`; → `grupos_hogar`, → `categorias_gasto`, `creado_por` → `users`; límite > 0 y `periodo_fin > periodo_inicio`                                                                                                                                                                                                                |
| `saldos_cruzados`        | `CrossBalance`           | `(grupo_id, usuario_a_id, usuario_b_id)` compuesta; → `grupos_hogar`, → `users` (x2); `usuario_a_id < usuario_b_id`; `monto_centavos` firmado                                                                                                                                                                                    |
| `liquidacion_historial`  | `SettlementTransition`   | `id`; `seq` de inserción; → `liquidaciones`, `actor_id` → `users`; `estado_anterior` nulo solo al crear; `estado_nuevo` distinto del anterior                                                                                                                                                                                    |
| `prestamos`              | `Loan`                   | `id`; `seq`; → `grupos_hogar`, `prestamista_id` y `prestatario_id` → `users` (distintos), `creado_por` → `users`; `monto_centavos` > 0, `saldo_centavos` entre 0 y el monto; `estado` `ACTIVE` o `PAID` coherente con el saldo                                                                                                   |
| `abonos_prestamo`        | `LoanPayment`            | `id`; `seq`; → `prestamos`, → `grupos_hogar`, `pagado_por` → `users`; `monto_centavos` > 0; `saldo_posterior_centavos` >= 0                                                                                                                                                                                                      |
| `inversiones`            | `Investment`             | `id`; → `grupos_hogar`, `creado_por` → `users`; `nombre` de 1 a 120 caracteres; `rendimiento_esperado` nulo o entre 0 y 1000; `estado` `ACTIVE` o `LIQUIDATED`; `invertido_centavos` >= 0                                                                                                                                        |
| `aportes_inversion`      | `InvestmentContribution` | `id`; `seq`; → `inversiones`, → `grupos_hogar`, `usuario_id` → `users`; `monto_centavos` > 0 (sin cuenta ni movimiento)                                                                                                                                                                                                          |
| `rendimientos_inversion` | `InvestmentReturn`       | `id`; `seq`; → `inversiones`, → `grupos_hogar`, `registrado_por` → `users`; `monto_centavos` distinto de 0 con signo                                                                                                                                                                                                             |
| `listas_compras`         | `ShoppingList`           | `id`; `seq`; → `grupos_hogar`, `creado_por` → `users`; `nombre` de 1 a 120 caracteres; `estado` `OPEN`, `PURCHASED` o `CANCELLED`                                                                                                                                                                                                |
| `items_lista_compras`    | `ShoppingListItem`       | `id`; `seq`; → `listas_compras`, → `grupos_hogar`, `agregado_por` y `comprado_por` → `users`; `cantidad` entre 1 y 9999; precios estimado y de compra nulos o > 0; `comprado_por`, `precio_compra_centavos` y `comprado_en` juntos nulos o juntos presentes                                                                      |
| `notificaciones`         | `Notification`           | `id`; `seq`; → `users` (destinatario y actor), → `liquidaciones`, → `grupos_hogar`, → `liquidacion_historial`; única por `(historial_id, usuario_id)`; `leida_en >= creado_en`                                                                                                                                                   |
| `sesiones_refresco`      | `RefreshSession`         | `id`; `family_id`; → `users` (`ON DELETE CASCADE`); `parent_id` → `sesiones_refresco` (`ON DELETE SET NULL`, índice único parcial: un hijo por padre); `token_hash` único (SHA-256 hex, nunca el token); `expires_at`, `used_at`, `revoked_at`, `revoked_reason`, `access_token_id`; índices por usuario, familia y vencimiento. |

- **Índices B-Tree compuestos:** `ix_gastos_grupo_fecha` sobre `gastos (grupo_id, fecha)` e `ix_liquidaciones_de_para` sobre `liquidaciones (de_usuario_id, para_usuario_id)`. Además hay un índice por cada clave foránea que no encabeza otro índice. Una prueba de integración comprueba con `EXPLAIN` (y `enable_seqscan = off`) que las consultas de `search` los usan.
- **Presupuestos:** `ix_presupuestos_grupo_periodo` sobre `presupuestos (grupo_id, periodo_inicio)` sirve al listado por hogar, categoría y mes; `ix_presupuestos_categoria_id` cubre la clave foránea. Sin borrado lógico (la tabla es solo de alta y lectura).
- **Índices de las notificaciones:** `ix_notificaciones_usuario` sobre `notificaciones (usuario_id, creado_en DESC, seq DESC)` sirve la bandeja ya ordenada (sin nodo `Sort`) y, al llevar un orden descendente que un `EntitySchema` no declara, se registra en `EXPRESSION_INDEXES` como de tipo `ordering`; `ix_notificaciones_usuario_no_leidas` es parcial (`WHERE leida_en IS NULL`, declarado con `where`) y sirve el conteo; `ix_liquidacion_historial_creado_en` sirve el barrido de recuperación. El orden de la bandeja es por `creado_en` (fecha del hecho) y no por `seq` para que un aviso recuperado tarde no quede por encima de otro más nuevo.
- **Índice de expresión:** `uq_categorias_gasto_nombre` es un índice único sobre `lower(nombre)`. Un `EntitySchema` de TypeORM no puede declararlo, así que lo crea la migración y la lista `EXPRESSION_INDEXES` (`src/infrastructure/postgres/expression-indexes.ts`) le dice a la prueba de deriva de esquema cuáles ignorar.
- **Catálogo base:** la migración `create-expense-catalog` siembra siete categorías con ids fijos (Alimentos, Renta, Servicios, Transporte, Entretenimiento, Salud y Otros) y `createMemoryRepositories()` las trae por defecto. Es dato de referencia: no depende de `npm run db:seed`.
- **`actualizado_en`:** lo mantiene el dominio (cada mutación devuelve la entidad con la hora nueva y `creado_en` intacto) y el adaptador lo guarda tal cual; no hay triggers.
- **Estados de liquidación:** `CALCULATED_PENDING` (por defecto), `NOTIFIED`, `PAID_UNDER_REVIEW`, `VERIFIED_SETTLED` y `CANCELLED`; `verificado_en` exige `pagado_en`. Las transiciones están en «Máquina de estados de las liquidaciones».
- **Borrado lógico** (`eliminado_en`) en `grupos_hogar`, `gastos`, `participaciones_gasto` y `liquidaciones`: `softDelete(id, at)` es una sola sentencia atómica que devuelve `false` si no hay una fila activa; todas las lecturas excluyen lo eliminado salvo `includeDeleted`; `save` nunca cambia el estado de eliminación almacenado. La unicidad `(gasto_id, usuario_id)` es un índice único parcial sobre las filas activas. **Borrado físico** en `categorias_gasto`, `users` y `miembros_grupo`: Postgres lo rechaza con `ForeignKeyViolationError` si quedan dependientes, también los eliminados lógicamente.
- **Orden de borrado:** liquidaciones, participaciones, gastos, membresías y, al final, el hogar; un gasto eliminado marca también sus participaciones (`softDeleteByExpense`) en la misma `UnitOfWork`.
- **Diferencias entre adaptadores:** la memoria no comprueba claves foráneas ni `RESTRICT`; compara el nombre de la categoría con `toLowerCase()` y Postgres con `lower()` (iguales en ASCII); un `softDelete` con fecha anterior a la creación da `DomainValidationError` en memoria y `DataIntegrityError` en Postgres.
- **Suma del reparto:** la invariante «suma de participaciones = monto del gasto» no es del esquema: la garantiza `CreateExpense` en una transacción.

## Scripts

| Command                                                                             | Description                                                                                            |
| ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `npm run dev`                                                                       | Servidor de desarrollo con recarga (tsx)                                                               |
| `npm run build` / `npm start`                                                       | Compila a `dist/` / ejecuta el servidor compilado                                                      |
| `npm run typecheck` / `typecheck:tests` / `lint` / `format:check`                   | Tipos (`typecheck:tests` cubre además `tests/` y `scripts/`), ESLint y Prettier sin modificar archivos |
| `npm run cluster` / `npm run start:cluster`                                         | Modo cluster (tsx / compilado)                                                                         |
| `npm run worker` / `npm run start:worker`                                           | Worker autónomo de la cola (tsx / compilado)                                                           |
| `npm run queue:dlq -- <list\|retry\|discard\|stats>`                                | CLI de la dead letter queue                                                                            |
| `npm run notifications:reconcile` / `notifications:cutoffs` / `projections:rebuild` | Reconciliar notificaciones / barrer cortes de tarjeta / reconstruir la proyección del hogar            |
| `npm run db:up` / `db:down` / `redis:up`                                            | Levanta o baja PostgreSQL / levanta Redis                                                              |
| `npm run db:migrate` / `db:seed` / `db:status` / `db:rollback`                      | Comandos de base de datos                                                                              |
| `npm run docker:up` / `docker:down` / `docker:ps` / `docker:logs`                   | Compose completo (API, worker, PostgreSQL, Redis, respaldo)                                            |
| `npm run docker:build` / `docker:backup` / `docker:backup:list`                     | Imagen de la API / respaldo manual / listado de respaldos                                              |
| `npm test` / `test:timing` / `test:integration` / `test:e2e` / `test:all`           | Capas de pruebas (ver «Pruebas por capas»)                                                             |
| `npm run test:layers` / `test:inventory` / `test:order`                             | Guardia de capas, inventario y determinismo                                                            |
| `npm run test:coverage` / `test:coverage:full`                                      | Cobertura de unit / de unit, integration y e2e fusionadas                                              |
| `npm run verify:final`                                                              | Verificación de cierre reproducible                                                                    |
| `npm run perf:seed` / `perf:k6` / `perf:explain` / `perf:load`                      | Dataset, carga k6, planes de consulta y carga propia                                                   |
| `npm run perf:index-experiment`                                                     | Experimento de índices                                                                                 |
| `npm run loadtest`                                                                  | autocannon contra `/api/v1/health`                                                                     |
| `npm run postman:export`                                                            | Regenera la colección Postman                                                                          |

## Capacidades

- Autenticación con JWT, contraseñas con bcrypt y roles por hogar.
- Cuentas de débito, crédito y efectivo, movimientos, transferencias, compras a plazos, pagos de tarjeta y avisos de corte.
- Hogares con gastos repartidos, saldos, plan mínimo de pagos, liquidaciones, préstamos, deudas entre miembros, listas de compras, presupuestos e inversiones.
- Contactos y deudas personales.
- Reportes mensuales, analíticos y exportables.
- Validación estricta con Zod, OpenAPI interactivo en `/api/docs` y colección de Postman.
- PostgreSQL con migraciones, caché Redis, cola BullMQ, WebSockets y bitácora de auditoría.
- Pruebas por capas con `node:test`, cobertura con c8 y CI en GitHub Actions; la guía de operación está en [`docs/operacion.md`](docs/operacion.md).
