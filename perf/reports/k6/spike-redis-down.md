# Prueba de pico con k6: spike-redis-down

- Fecha: 2026-12-05T20:25:21.566Z
- Versión de k6: k6 v2.4.0 (commit/devel, go1.27.4, linux/amd64)
- Perfil: pico (ramping-vus: 5s a 250 VUs, meseta 10s, bajada 5s; sleep(1); solo lecturas; calentamiento en setup; lectura del pool cada 1s y 5s despues del pico; Redis caido)

## Entorno

docker compose (postgres 16, redis 7, una replica de app con UV_THREADPOOL_SIZE=16, worker externo; NODE_ENV=production, PERSISTENCE_DRIVER=postgres, DATABASE_POOL_MAX por defecto (10), METRICS_TOKEN definido), host Linux 16 CPU y 29 GiB de RAM, k6 en el mismo host, sin otras suites activas, version 1.0.0; Redis detenido durante la corrida

## Dataset

perf:seed --profile standard (2000 usuarios, 200 hogares, 300000 gastos, 100000 liquidaciones) en la base backend_perf; misma instancia de app que la corrida final, con Redis detenido

## Resultados

| Métrica | Valor |
| --- | --- |
| Peticiones HTTP | 19126 (738.78/s) |
| Iteraciones | 3839 |
| Iteraciones con escritura (`POST /gastos`) | 0 |
| VUs máximos | 251 |
| Peticiones fallidas | 0 (tasa 0) |
| Checks | 45840 aprobados, 0 fallidos |
| Respuestas 429 | 0 |
| Respuestas 401 | 0 |

## Latencia (`http_req_duration`, ms)

| Estadístico | Valor |
| --- | --- |
| avg | 2.76 |
| med | 1.7 |
| p(90) | 5.49 |
| p(95) | 8.6 |
| p(99) | 17.39 |
| max | 192.14 |

## Umbrales

| Métrica | Umbral | Resultado |
| --- | --- | --- |
| http_req_failed | `rate<0.01` | aprobado |
| metrics_ok | `rate==1` | aprobado |
| http_req_duration | `p(95)<200` | aprobado |
| pg_pool_samples | `count>=10` | aprobado |
| http_req_failed{scenario:spike} | `rate<0.01` | aprobado |
| http_req_duration{name:metrics} | `p(95)<50` | aprobado |
| http_5xx{scenario:spike} | `count==0` | aprobado |
| pg_pool_within_max | `rate==1` | aprobado |
| pg_pool_waiting_after_spike | `value==0` | aprobado |
| pg_pool_errors | `value==0` | aprobado |
| cache_mode_memory | `rate==1` | aprobado |

## Pico: caché y pool de PostgreSQL

| Métrica | Valor |
| --- | --- |
| Cache Hit Ratio de Redis (acumulado, con calentamiento) | no aplica (Redis caído, caché en memoria) |
| Lecturas correctas del endpoint de métricas (tasa, 1 = todas) | 1 |
| Muestras del pool durante el pico (una por segundo) | 20 |
| Latencia de la lectura de métricas, p(95) (ms) | 2.71 |
| Respuestas 5xx | 0 |
| Pool: máximo configurado | 10 |
| Pool: conexiones totales (pico) | 10 |
| Pool: ociosas (pico) | 10 |
| Pool: en espera (pico) | 0 |
| Pool: en espera 5 s después del pico | 0 |
| Pool: errores | 0 |
