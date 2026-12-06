# Load report: before

- profile: standard; concurrency: 10; distinct URLs: 200; seed: 1; warm-up: 50 discarded requests per run
- postgres: PostgreSQL 16.15; node: v26.10.0; cpu: AMD Ryzen 7 7730U with Radeon Graphics x16; memory: 29 GB
- scenarios: A no cache; B cold cache (LRU only); C warm cache (LRU only); D warm cache with Redis; E Redis stopped mid-run (degradation)
- scenario E: Redis stopped halfway through the gastos run and kept down for liquidaciones

| Scenario | Listing | Requests | Errors | p50 ms | p95 ms | p99 ms | max ms | req/s | Hit ratio | Statuses |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| A | gastos | 188 | 0 | 27.4 | 97.3 | 150.2 | 171.0 | 246 | 0 % | 200:188 |
| A | liquidaciones | 212 | 0 | 24.6 | 35.4 | 41.1 | 41.7 | 472 | 0 % | 200:212 |
| B | gastos | 94 | 0 | 32.5 | 96.8 | 152.0 | 152.0 | 214 | 0 % | 200:94 |
| B | liquidaciones | 106 | 0 | 24.7 | 36.4 | 37.4 | 39.6 | 442 | 2 % | 200:106 |
| C | gastos | 94 | 0 | 15.5 | 25.4 | 27.4 | 27.4 | 610 | 100 % | 200:94 |
| C | liquidaciones | 106 | 0 | 10.5 | 13.2 | 14.1 | 14.6 | 948 | 100 % | 200:106 |
| D | gastos | 94 | 0 | 18.2 | 26.7 | 28.1 | 28.1 | 558 | 100 % | 200:94 |
| D | liquidaciones | 106 | 0 | 12.3 | 15.7 | 18.6 | 19.5 | 798 | 100 % | 200:106 |
| E | gastos | 94 | 0 | 16.7 | 25.8 | 28.9 | 28.9 | 590 | 100 % | 200:94 |
| E | liquidaciones | 106 | 0 | 23.3 | 34.6 | 43.9 | 45.0 | 463 | 0 % | 200:106 |

Figures depend on the machine and are not transferable between machines.
