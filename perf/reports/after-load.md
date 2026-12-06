# Load report: after

- profile: standard; concurrency: 10; distinct URLs: 200; seed: 1; warm-up: 50 discarded requests per run
- postgres: PostgreSQL 16.15; node: v26.10.0; cpu: AMD Ryzen 7 7730U with Radeon Graphics x16; memory: 29 GB
- scenarios: A no cache; B cold cache (LRU only); C warm cache (LRU only); D warm cache with Redis; E Redis stopped mid-run (degradation)
- scenario E: Redis stopped halfway through the gastos run and kept down for liquidaciones

| Scenario | Listing | Requests | Errors | p50 ms | p95 ms | p99 ms | max ms | req/s | Hit ratio | Statuses |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| A | gastos | 188 | 0 | 26.9 | 98.7 | 150.7 | 152.9 | 247 | 0 % | 200:188 |
| A | liquidaciones | 212 | 0 | 23.2 | 34.8 | 39.2 | 41.7 | 488 | 0 % | 200:212 |
| B | gastos | 94 | 0 | 30.7 | 98.3 | 140.6 | 140.6 | 217 | 0 % | 200:94 |
| B | liquidaciones | 106 | 0 | 25.4 | 35.4 | 39.0 | 39.0 | 453 | 2 % | 200:106 |
| C | gastos | 94 | 0 | 15.2 | 23.8 | 27.6 | 27.6 | 633 | 100 % | 200:94 |
| C | liquidaciones | 106 | 0 | 9.9 | 13.1 | 15.1 | 16.4 | 972 | 100 % | 200:106 |
| D | gastos | 94 | 0 | 18.5 | 24.4 | 26.3 | 26.3 | 564 | 100 % | 200:94 |
| D | liquidaciones | 106 | 0 | 10.4 | 14.2 | 15.1 | 17.1 | 933 | 100 % | 200:106 |
| E | gastos | 94 | 0 | 17.1 | 21.9 | 27.1 | 27.1 | 608 | 100 % | 200:94 |
| E | liquidaciones | 106 | 0 | 25.0 | 34.8 | 42.0 | 49.7 | 448 | 0 % | 200:106 |

Figures depend on the machine and are not transferable between machines.
