# Carga sostenida con k6: sustained

- Fecha: 2026-12-02T00:35:57.724Z
- Versión de k6: k6 v2.4.0 (commit/devel, go1.27.4, linux/amd64)
- Perfil: ramping-vus: 30s a 100 VUs, meseta 3m, bajada 15s; sleep(1); 1 de 5 iteraciones escribe

## Entorno

docker compose (postgres 16, redis 7, app, worker externo; NODE_ENV=production, PERSISTENCE_DRIVER=postgres, DATABASE_POOL_MAX por defecto), host Linux 16 CPU y 29 GiB de RAM, k6 en el mismo host, sin otras suites activas

## Dataset

perf:seed --profile standard (2000 usuarios, 200 hogares, 300000 gastos, 100000 liquidaciones) en la base backend_perf, sembrada antes de la corrida

## Resultados

| Métrica | Valor |
| --- | --- |
| Peticiones HTTP | 103915 (458.74/s) |
| Iteraciones | 19975 |
| Iteraciones con escritura (`POST /gastos`) | 4036 |
| VUs máximos | 100 |
| Peticiones fallidas | 0 (tasa 0) |
| Checks | 243736 aprobados, 0 fallidos |
| Respuestas 429 | 0 |
| Respuestas 401 | 0 |

## Latencia (`http_req_duration`, ms)

| Estadístico | Valor |
| --- | --- |
| avg | 2.83 |
| med | 1.61 |
| p(90) | 6.43 |
| p(95) | 10.17 |
| p(99) | 17.21 |
| max | 609.76 |

## Umbrales

| Métrica | Umbral | Resultado |
| --- | --- | --- |
| http_req_duration | `p(95)<200` | aprobado |
| http_req_failed | `rate<0.01` | aprobado |
