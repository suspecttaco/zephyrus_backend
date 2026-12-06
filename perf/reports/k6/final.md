# Carga sostenida con k6: final

- Fecha: 2026-12-05T20:24:34.822Z
- Versión de k6: k6 v2.4.0 (commit/devel, go1.27.4, linux/amd64)
- Perfil: sostenida (ramping-vus: 30s a 100 VUs, meseta 3m, bajada 15s; sleep(1); 1 de 5 iteraciones escribe); luego pico (ramping-vus: 5s a 250 VUs, meseta 10s, bajada 5s; sleep(1); solo lecturas; calentamiento en setup; lectura del pool cada 1s y 5s despues del pico; Redis disponible)

## Entorno

docker compose (postgres 16, redis 7, una replica de app con UV_THREADPOOL_SIZE=16, worker externo; NODE_ENV=production, PERSISTENCE_DRIVER=postgres, DATABASE_POOL_MAX por defecto (10), METRICS_TOKEN definido), host Linux 16 CPU y 29 GiB de RAM, k6 en el mismo host, sin otras suites activas, version 1.0.0

## Dataset

perf:seed --profile standard (2000 usuarios, 200 hogares, 300000 gastos, 100000 liquidaciones) en la base backend_perf, sembrada justo antes de la corrida con la app recreada (contadores en cero)

## Resultados

| Métrica | Valor |
| --- | --- |
| Peticiones HTTP | 122603 (460.89/s) |
| Iteraciones | 23728 |
| Iteraciones con escritura (`POST /gastos`) | 4032 |
| VUs máximos | 251 |
| Peticiones fallidas | 0 (tasa 0) |
| Checks | 288540 aprobados, 0 fallidos |
| Respuestas 429 | 0 |
| Respuestas 401 | 0 |

## Latencia (`http_req_duration`, ms)

| Estadístico | Valor |
| --- | --- |
| avg | 3.54 |
| med | 1.84 |
| p(90) | 9.3 |
| p(95) | 12.34 |
| p(99) | 21.1 |
| max | 204.17 |

## Umbrales

| Métrica | Umbral | Resultado |
| --- | --- | --- |
| http_req_duration | `p(95)<200` | aprobado |
| http_req_failed | `rate<0.01` | aprobado |
| pg_pool_errors | `value==0` | aprobado |
| pg_pool_within_max | `rate==1` | aprobado |
| metrics_ok | `rate==1` | aprobado |
| cache_hit_ratio | `value>=0.8` | aprobado |
| pg_pool_waiting_after_spike | `value==0` | aprobado |
| http_req_duration{name:metrics} | `p(95)<50` | aprobado |
| http_5xx{scenario:spike} | `count==0` | aprobado |
| pg_pool_samples | `count>=10` | aprobado |
| http_req_failed{scenario:spike} | `rate<0.01` | aprobado |

## Pico: caché y pool de PostgreSQL

| Métrica | Valor |
| --- | --- |
| Cache Hit Ratio de Redis (acumulado, con calentamiento) | 85.05 % |
| Lecturas correctas del endpoint de métricas (tasa, 1 = todas) | 1 |
| Muestras del pool durante el pico (una por segundo) | 20 |
| Latencia de la lectura de métricas, p(95) (ms) | 3.44 |
| Respuestas 5xx | 0 |
| Pool: máximo configurado | 10 |
| Pool: conexiones totales (pico) | 10 |
| Pool: ociosas (pico) | 10 |
| Pool: en espera (pico) | 3 |
| Pool: en espera 5 s después del pico | 0 |
| Pool: errores | 0 |
