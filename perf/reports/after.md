# Plan report: after

- label: after
- profile: standard (gastos 300000, participaciones_gasto 900000, liquidaciones 100000, users 2000, grupos_hogar 200)
- postgres: PostgreSQL 16.15; node: v26.10.0; cpu: AMD Ryzen 7 7730U with Radeon Graphics x16; memory: 29 GB
- planner: defaults (no enable_seqscan override); 1 warm-up run and 5 measured runs per statement, median reported

| Query | Kind | Execution ms | Buffers (hit+read) | Access | Sort rows | Seq scans |
| --- | --- | ---: | ---: | --- | ---: | --- |
| Q1-expenses-default-hot-p1 | data | 0.07 | 28 | ix_gastos_grupo_fecha | 23 | - |
| Q1-expenses-default-hot-p1 | count | 17.57 | 6123 | - | 0 | gastos |
| Q6-settlements-default-hot-p1 | data | 7.40 | 1978 | ix_liquidaciones_grupo_id | 17999 | - |
| Q6-settlements-default-hot-p1 | count | 3.97 | 1978 | ix_liquidaciones_grupo_id | 0 | - |
| Q1-expenses-default-hot-mid | data | 0.76 | 1120 | ix_gastos_grupo_fecha | 1003 | - |
| Q1-expenses-default-hot-mid | count | 17.55 | 6123 | - | 0 | gastos |
| Q6-settlements-default-hot-mid | data | 8.70 | 1978 | ix_liquidaciones_grupo_id | 17999 | - |
| Q6-settlements-default-hot-mid | count | 4.46 | 1978 | ix_liquidaciones_grupo_id | 0 | - |
| Q1-expenses-default-hot-worst | data | 61.78 | 6237 | ix_gastos_grupo_fecha | 54003 | - |
| Q1-expenses-default-hot-worst | count | 17.07 | 6123 | - | 0 | gastos |
| Q6-settlements-default-hot-worst | data | 21.15 | 1978 | ix_liquidaciones_grupo_id | 17999 | - |
| Q6-settlements-default-hot-worst | count | 4.66 | 1978 | ix_liquidaciones_grupo_id | 0 | - |
| Q2-expenses-month-hot-p1 | data | 0.06 | 28 | ix_gastos_grupo_fecha | 23 | - |
| Q2-expenses-month-hot-p1 | count | 0.94 | 1673 | ix_gastos_grupo_fecha | 0 | - |
| Q2-expenses-month-hot-mid | data | 0.09 | 74 | ix_gastos_grupo_fecha | 64 | - |
| Q2-expenses-month-hot-mid | count | 0.93 | 1673 | ix_gastos_grupo_fecha | 0 | - |
| Q3-expenses-category-hot-p1 | data | 0.14 | 487 | ix_gastos_grupo_fecha | 21 | - |
| Q3-expenses-category-hot-p1 | count | 4.96 | 6127 | ix_gastos_categoria_id | 0 | - |
| Q3-expenses-category-hot-mid | data | 0.56 | 2277 | ix_gastos_grupo_fecha | 102 | - |
| Q3-expenses-category-hot-mid | count | 5.19 | 6127 | ix_gastos_categoria_id | 0 | - |
| Q4-expenses-amount-hot-p1 | data | 20.18 | 6195 | - | 54003 | gastos |
| Q4-expenses-amount-hot-p1 | count | 16.70 | 6123 | - | 0 | gastos |
| Q4-expenses-created-hot-p1 | data | 21.28 | 6213 | - | 54003 | gastos |
| Q4-expenses-created-hot-p1 | count | 16.98 | 6123 | - | 0 | gastos |
| Q5-expenses-range-hot-p1 | data | 0.07 | 38 | ix_gastos_grupo_fecha | 31 | - |
| Q5-expenses-range-hot-p1 | count | 3.07 | 3674 | ix_gastos_grupo_fecha | 0 | - |
| Q6-settlements-amount-hot-p1 | data | 7.32 | 1978 | ix_liquidaciones_grupo_id | 17999 | - |
| Q6-settlements-amount-hot-p1 | count | 3.86 | 1978 | ix_liquidaciones_grupo_id | 0 | - |
| Q6-settlements-status-hot-p1 | data | 7.16 | 1978 | ix_liquidaciones_grupo_id | 17999 | - |
| Q6-settlements-status-hot-p1 | count | 4.29 | 1978 | ix_liquidaciones_grupo_id | 0 | - |
| Q7-settlements-pending-hot-p1 | data | 6.13 | 1978 | ix_liquidaciones_grupo_id | 10729 | - |
| Q7-settlements-pending-hot-p1 | count | 4.25 | 1978 | ix_liquidaciones_grupo_id | 0 | - |
| Q7-settlements-pending-hot-mid | data | 6.31 | 1978 | ix_liquidaciones_grupo_id | 10729 | - |
| Q7-settlements-pending-hot-mid | count | 4.22 | 1978 | ix_liquidaciones_grupo_id | 0 | - |
| Q7-settlements-closed-hot-p1 | data | 5.10 | 1978 | ix_liquidaciones_grupo_id | 7270 | - |
| Q7-settlements-closed-hot-p1 | count | 3.73 | 1978 | ix_liquidaciones_grupo_id | 0 | - |
| Q7-settlements-single-status-hot-p1 | data | 4.00 | 1978 | ix_liquidaciones_grupo_id | 3636 | - |
| Q7-settlements-single-status-hot-p1 | count | 3.11 | 1978 | ix_liquidaciones_grupo_id | 0 | - |
| Q8-settlements-parties-hot-p1 | data | 0.20 | 226 | ix_liquidaciones_de_para | 180 | - |
| Q8-settlements-parties-hot-p1 | count | 0.14 | 226 | ix_liquidaciones_de_para | 0 | - |
| Q1-expenses-default-avg-p1 | data | 0.05 | 30 | ix_gastos_grupo_fecha | 21 | - |
| Q1-expenses-default-avg-p1 | count | 0.72 | 1216 | ix_gastos_grupo_fecha | 0 | - |
| Q6-settlements-default-avg-p1 | data | 0.32 | 404 | ix_liquidaciones_grupo_id | 360 | - |
| Q6-settlements-default-avg-p1 | count | 0.23 | 404 | ix_liquidaciones_grupo_id | 0 | - |
| Q1-expenses-default-avg-mid | data | 1.24 | 1216 | ix_gastos_grupo_fecha | 1084 | - |
| Q1-expenses-default-avg-mid | count | 0.74 | 1216 | ix_gastos_grupo_fecha | 0 | - |
| Q6-settlements-default-avg-mid | data | 0.42 | 404 | ix_liquidaciones_grupo_id | 360 | - |
| Q6-settlements-default-avg-mid | count | 0.25 | 404 | ix_liquidaciones_grupo_id | 0 | - |
| Q1-expenses-default-avg-worst | data | 1.23 | 1216 | ix_gastos_grupo_fecha | 1084 | - |
| Q1-expenses-default-avg-worst | count | 0.73 | 1216 | ix_gastos_grupo_fecha | 0 | - |
| Q6-settlements-default-avg-worst | data | 0.42 | 404 | ix_liquidaciones_grupo_id | 360 | - |
| Q6-settlements-default-avg-worst | count | 0.23 | 404 | ix_liquidaciones_grupo_id | 0 | - |
| Q2-expenses-month-avg-p1 | data | 0.04 | 24 | ix_gastos_grupo_fecha | 21 | - |
| Q2-expenses-month-avg-p1 | count | 0.06 | 39 | ix_gastos_grupo_fecha | 0 | - |
| Q2-expenses-month-avg-mid | data | 0.07 | 39 | ix_gastos_grupo_fecha | 35 | - |
| Q2-expenses-month-avg-mid | count | 0.06 | 39 | ix_gastos_grupo_fecha | 0 | - |
| Q3-expenses-category-avg-p1 | data | 1.05 | 84 | ix_gastos_grupo_fecha, ix_gastos_categoria_id | 51 | - |
| Q3-expenses-category-avg-p1 | count | 1.02 | 84 | ix_gastos_grupo_fecha, ix_gastos_categoria_id | 0 | - |
| Q3-expenses-category-avg-mid | data | 1.05 | 84 | ix_gastos_grupo_fecha, ix_gastos_categoria_id | 51 | - |
| Q3-expenses-category-avg-mid | count | 1.06 | 84 | ix_gastos_grupo_fecha, ix_gastos_categoria_id | 0 | - |
| Q4-expenses-amount-avg-p1 | data | 0.89 | 1216 | ix_gastos_grupo_fecha | 1084 | - |
| Q4-expenses-amount-avg-p1 | count | 0.71 | 1216 | ix_gastos_grupo_fecha | 0 | - |
| Q4-expenses-created-avg-p1 | data | 0.90 | 1216 | ix_gastos_grupo_fecha | 1084 | - |
| Q4-expenses-created-avg-p1 | count | 0.72 | 1216 | ix_gastos_grupo_fecha | 0 | - |
| Q5-expenses-range-avg-p1 | data | 0.05 | 25 | ix_gastos_grupo_fecha | 21 | - |
| Q5-expenses-range-avg-p1 | count | 0.09 | 106 | ix_gastos_grupo_fecha | 0 | - |
| Q6-settlements-amount-avg-p1 | data | 0.32 | 404 | ix_liquidaciones_grupo_id | 360 | - |
| Q6-settlements-amount-avg-p1 | count | 0.22 | 404 | ix_liquidaciones_grupo_id | 0 | - |
| Q6-settlements-status-avg-p1 | data | 0.32 | 404 | ix_liquidaciones_grupo_id | 360 | - |
| Q6-settlements-status-avg-p1 | count | 0.23 | 404 | ix_liquidaciones_grupo_id | 0 | - |
| Q7-settlements-pending-avg-p1 | data | 0.33 | 404 | ix_liquidaciones_grupo_id | 216 | - |
| Q7-settlements-pending-avg-p1 | count | 0.26 | 404 | ix_liquidaciones_grupo_id | 0 | - |
| Q7-settlements-pending-avg-mid | data | 0.37 | 404 | ix_liquidaciones_grupo_id | 216 | - |
| Q7-settlements-pending-avg-mid | count | 0.22 | 404 | ix_liquidaciones_grupo_id | 0 | - |
| Q7-settlements-closed-avg-p1 | data | 0.27 | 404 | ix_liquidaciones_grupo_id | 144 | - |
| Q7-settlements-closed-avg-p1 | count | 0.22 | 404 | ix_liquidaciones_grupo_id | 0 | - |
| Q7-settlements-single-status-avg-p1 | data | 0.22 | 404 | ix_liquidaciones_grupo_id | 71 | - |
| Q7-settlements-single-status-avg-p1 | count | 0.20 | 404 | ix_liquidaciones_grupo_id | 0 | - |
| Q8-settlements-parties-avg-p1 | data | 0.08 | 4 | ix_liquidaciones_de_para, ix_liquidaciones_grupo_id | 0 | - |
| Q3-expenses-paid-by-hot-p1 | data | 0.13 | 308 | ix_gastos_grupo_fecha | 21 | - |
| Q3-expenses-paid-by-hot-p1 | count | 6.61 | 5049 | ix_gastos_pagado_por, ix_gastos_grupo_fecha | 0 | - |
| Q8-settlements-user-only-p1 | data | 0.19 | 226 | ix_liquidaciones_de_para | 180 | - |
| Q8-settlements-user-only-p1 | count | 0.13 | 226 | ix_liquidaciones_de_para | 0 | - |
| Q9-participations-by-expense-p1 | data | 0.03 | 4 | uq_participaciones_gasto_gasto_usuario | 3 | - |
| Q9-participations-by-expense-batch | data | 0.18 | 322 | uq_participaciones_gasto_gasto_usuario | 0 | - |
| Q9-participations-by-user-p1 | data | 8.46 | 6824 | ix_participaciones_gasto_usuario_id | 15450 | - |
| Q9-participations-by-user-p1 | count | 8.28 | 6824 | ix_participaciones_gasto_usuario_id | 0 | - |
| Q9-participations-by-group-avg-p1 | data | 7.24 | 5964 | ix_gastos_grupo_fecha, uq_participaciones_gasto_gasto_usuario | 3252 | - |
| Q9-participations-by-group-avg-p1 | count | 7.40 | 5955 | ix_gastos_grupo_fecha, uq_participaciones_gasto_gasto_usuario | 3252 | - |
| Q9-participations-by-group-hot-p1 | data | 75.21 | 17492 | - | 162009 | participaciones_gasto, gastos |
| Q9-participations-by-group-hot-p1 | count | 201.62 | 17422 | ix_gastos_grupo_fecha | 162009 | participaciones_gasto |
| Q10-groups-by-member-p1 | data | 0.09 | 6 | ix_miembros_grupo_usuario_id | 1 | grupos_hogar |
| Q10-groups-by-member-mid | data | 0.09 | 6 | ix_miembros_grupo_usuario_id | 1 | grupos_hogar |
| Q10-groups-by-member-mid | count | 0.09 | 6 | ix_miembros_grupo_usuario_id | 1 | grupos_hogar |
| Q10-groups-list-created-by-p1 | data | 0.02 | 3 | - | 1 | grupos_hogar |
| Q11-categories-p1 | data | 0.02 | 1 | - | 20 | categorias_gasto |
| Q11-categories-p1 | count | 0.01 | 1 | - | 0 | categorias_gasto |
| Q12-users-list-p1 | data | 0.49 | 43 | - | 2000 | users |
| Q12-users-list-p1 | count | 0.16 | 43 | - | 0 | users |
| Q12-users-list-mid | data | 1.90 | 43 | - | 2000 | users |
| Q12-users-list-mid | count | 0.16 | 43 | - | 0 | users |
| Q12-users-list-name | data | 0.54 | 43 | - | 2000 | users |
| Q12-users-list-name | count | 0.16 | 43 | - | 0 | users |
