# Prueba de pico con k6: spike-redis-down-before

- Fecha: 2026-12-02T01:29:09.644Z
- Versión de k6: k6 v2.4.0 (commit/devel, go1.27.4, linux/amd64)
- Perfil: pico (ramping-vus: 5s a 250 VUs, meseta 10s, bajada 5s; sleep(1); solo lecturas; calentamiento en setup; lectura del pool cada 1s y 5s despues del pico; Redis caido)

## Entorno

ANTES del ajuste de hilos: docker compose (postgres 16, una replica de app con UV_THREADPOOL_SIZE=4, el valor por defecto de Node; worker externo; Redis detenido con docker compose stop redis antes de la corrida; NODE_ENV=production, PERSISTENCE_DRIVER=postgres, DATABASE_POOL_MAX=10 por defecto, METRICS_TOKEN definido), host Linux 16 CPU y 29 GiB de RAM, k6 en el mismo host, sin otras suites activas

## Dataset

perf:seed --profile standard (2000 usuarios, 200 hogares, 300000 gastos, 100000 liquidaciones) en la base backend_perf, sembrada justo antes de la corrida

## Resultados

| Métrica | Valor |
| --- | --- |
| Peticiones HTTP | 18671 (664.47/s) |
| Iteraciones | 3744 |
| Iteraciones con escritura (`POST /gastos`) | 0 |
| VUs máximos | 251 |
| Peticiones fallidas | 27 (tasa 0.0014460928712977344) |
| Checks | 44674 aprobados, 74 fallidos |
| Respuestas 429 | 0 |
| Respuestas 401 | 0 |

## Latencia (`http_req_duration`, ms)

| Estadístico | Valor |
| --- | --- |
| avg | 9.44 |
| med | 1.56 |
| p(90) | 3.89 |
| p(95) | 5.37 |
| p(99) | 9.83 |
| max | 5007.18 |

## Umbrales

| Métrica | Umbral | Resultado |
| --- | --- | --- |
| pg_pool_within_max | `rate==1` | aprobado |
| http_req_failed{scenario:spike} | `rate<0.01` | aprobado |
| metrics_ok | `rate==1` | aprobado |
| cache_mode_memory | `rate==1` | aprobado |
| http_req_failed | `rate<0.01` | aprobado |
| pg_pool_errors | `value==0` | aprobado |
| http_5xx{scenario:spike} | `count==0` | fallido |
| pg_pool_waiting_after_spike | `value==0` | aprobado |
| http_req_duration | `p(95)<200` | aprobado |

## Pico: caché y pool de PostgreSQL

| Métrica | Valor |
| --- | --- |
| Cache Hit Ratio de Redis (acumulado, con calentamiento) | no aplica (Redis caído, caché en memoria) |
| Lecturas del endpoint de métricas correctas | 1 |
| Respuestas 5xx | 27 |
| Pool: máximo configurado | 10 |
| Pool: conexiones totales (pico) | 10 |
| Pool: ociosas (pico) | 1 |
| Pool: en espera (pico) | 5 |
| Pool: en espera 5 s después del pico | 0 |
| Pool: errores | 0 |
