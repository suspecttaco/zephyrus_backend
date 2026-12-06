# Plan report: before

- label: before
- profile: standard (gastos 300000, participaciones_gasto 900000, liquidaciones 100000, users 2000, grupos_hogar 200)
- postgres: PostgreSQL 16.15; node: v26.10.0; cpu: AMD Ryzen 7 7730U with Radeon Graphics x16; memory: 29 GB
- planner: defaults (no enable_seqscan override); 1 warm-up run and 5 measured runs per statement, median reported

| Query | Kind | Execution ms | Buffers (hit+read) | Access | Sort rows | Seq scans |
| --- | --- | ---: | ---: | --- | ---: | --- |
| Q1-expenses-default-hot-p1 | count | 17.00 | 6123 | - | 0 | gastos |
| Q1-expenses-default-hot-p1 | data | 0.07 | 28 | ix_gastos_grupo_fecha | 23 | - |
| Q6-settlements-default-hot-p1 | count | 4.60 | 1978 | ix_liquidaciones_grupo_id | 0 | - |
| Q6-settlements-default-hot-p1 | data | 7.64 | 1978 | ix_liquidaciones_grupo_id | 17999 | - |
| Q1-expenses-default-hot-mid | count | 16.76 | 6123 | - | 0 | gastos |
| Q1-expenses-default-hot-mid | data | 0.86 | 1120 | ix_gastos_grupo_fecha | 1003 | - |
| Q6-settlements-default-hot-mid | count | 3.98 | 1978 | ix_liquidaciones_grupo_id | 0 | - |
| Q6-settlements-default-hot-mid | data | 7.96 | 1978 | ix_liquidaciones_grupo_id | 17999 | - |
| Q1-expenses-default-hot-worst | count | 16.71 | 6123 | - | 0 | gastos |
| Q1-expenses-default-hot-worst | data | 59.41 | 6237 | ix_gastos_grupo_fecha | 54003 | - |
| Q6-settlements-default-hot-worst | count | 4.28 | 1978 | ix_liquidaciones_grupo_id | 0 | - |
| Q6-settlements-default-hot-worst | data | 20.28 | 1978 | ix_liquidaciones_grupo_id | 17999 | - |
| Q2-expenses-month-hot-p1 | count | 0.93 | 1673 | ix_gastos_grupo_fecha | 0 | - |
| Q2-expenses-month-hot-p1 | data | 0.07 | 28 | ix_gastos_grupo_fecha | 23 | - |
| Q2-expenses-month-hot-mid | count | 0.93 | 1673 | ix_gastos_grupo_fecha | 0 | - |
| Q2-expenses-month-hot-mid | data | 0.09 | 74 | ix_gastos_grupo_fecha | 64 | - |
| Q3-expenses-category-hot-p1 | count | 5.11 | 6127 | ix_gastos_categoria_id | 0 | - |
| Q3-expenses-category-hot-p1 | data | 0.15 | 487 | ix_gastos_grupo_fecha | 21 | - |
| Q3-expenses-category-hot-mid | count | 5.43 | 6127 | ix_gastos_categoria_id | 0 | - |
| Q3-expenses-category-hot-mid | data | 0.54 | 2277 | ix_gastos_grupo_fecha | 102 | - |
| Q4-expenses-amount-hot-p1 | count | 16.86 | 6123 | - | 0 | gastos |
| Q4-expenses-amount-hot-p1 | data | 19.98 | 6195 | - | 54003 | gastos |
| Q4-expenses-created-hot-p1 | count | 16.79 | 6123 | - | 0 | gastos |
| Q4-expenses-created-hot-p1 | data | 19.88 | 6213 | - | 54003 | gastos |
| Q5-expenses-range-hot-p1 | count | 3.16 | 3674 | ix_gastos_grupo_fecha | 0 | - |
| Q5-expenses-range-hot-p1 | data | 0.09 | 38 | ix_gastos_grupo_fecha | 31 | - |
| Q6-settlements-amount-hot-p1 | count | 4.75 | 1978 | ix_liquidaciones_grupo_id | 0 | - |
| Q6-settlements-amount-hot-p1 | data | 6.80 | 1978 | ix_liquidaciones_grupo_id | 17999 | - |
| Q6-settlements-status-hot-p1 | count | 3.95 | 1978 | ix_liquidaciones_grupo_id | 0 | - |
| Q6-settlements-status-hot-p1 | data | 7.03 | 1978 | ix_liquidaciones_grupo_id | 17999 | - |
| Q7-settlements-pending-hot-p1 | count | 4.47 | 1978 | ix_liquidaciones_grupo_id | 0 | - |
| Q7-settlements-pending-hot-p1 | data | 7.27 | 1978 | ix_liquidaciones_grupo_id | 10729 | - |
| Q7-settlements-pending-hot-mid | count | 4.66 | 1978 | ix_liquidaciones_grupo_id | 0 | - |
| Q7-settlements-pending-hot-mid | data | 7.32 | 1978 | ix_liquidaciones_grupo_id | 10729 | - |
| Q7-settlements-closed-hot-p1 | count | 4.36 | 1978 | ix_liquidaciones_grupo_id | 0 | - |
| Q7-settlements-closed-hot-p1 | data | 5.23 | 1978 | ix_liquidaciones_grupo_id | 7270 | - |
| Q7-settlements-single-status-hot-p1 | count | 3.23 | 1978 | ix_liquidaciones_grupo_id | 0 | - |
| Q7-settlements-single-status-hot-p1 | data | 3.98 | 1978 | ix_liquidaciones_grupo_id | 3636 | - |
| Q8-settlements-parties-hot-p1 | count | 0.14 | 226 | ix_liquidaciones_de_para | 0 | - |
| Q8-settlements-parties-hot-p1 | data | 0.20 | 226 | ix_liquidaciones_de_para | 180 | - |
| Q1-expenses-default-avg-p1 | count | 0.72 | 1216 | ix_gastos_grupo_fecha | 0 | - |
| Q1-expenses-default-avg-p1 | data | 0.06 | 30 | ix_gastos_grupo_fecha | 21 | - |
| Q6-settlements-default-avg-p1 | count | 0.24 | 404 | ix_liquidaciones_grupo_id | 0 | - |
| Q6-settlements-default-avg-p1 | data | 0.32 | 404 | ix_liquidaciones_grupo_id | 360 | - |
| Q1-expenses-default-avg-mid | count | 0.71 | 1216 | ix_gastos_grupo_fecha | 0 | - |
| Q1-expenses-default-avg-mid | data | 1.20 | 1216 | ix_gastos_grupo_fecha | 1084 | - |
| Q6-settlements-default-avg-mid | count | 0.23 | 404 | ix_liquidaciones_grupo_id | 0 | - |
| Q6-settlements-default-avg-mid | data | 0.41 | 404 | ix_liquidaciones_grupo_id | 360 | - |
| Q1-expenses-default-avg-worst | count | 0.74 | 1216 | ix_gastos_grupo_fecha | 0 | - |
| Q1-expenses-default-avg-worst | data | 1.21 | 1216 | ix_gastos_grupo_fecha | 1084 | - |
| Q6-settlements-default-avg-worst | count | 0.23 | 404 | ix_liquidaciones_grupo_id | 0 | - |
| Q6-settlements-default-avg-worst | data | 0.39 | 404 | ix_liquidaciones_grupo_id | 360 | - |
| Q2-expenses-month-avg-p1 | count | 0.06 | 39 | ix_gastos_grupo_fecha | 0 | - |
| Q2-expenses-month-avg-p1 | data | 0.05 | 24 | ix_gastos_grupo_fecha | 21 | - |
| Q2-expenses-month-avg-mid | count | 0.06 | 39 | ix_gastos_grupo_fecha | 0 | - |
| Q2-expenses-month-avg-mid | data | 0.07 | 39 | ix_gastos_grupo_fecha | 35 | - |
| Q3-expenses-category-avg-p1 | count | 1.01 | 84 | ix_gastos_grupo_fecha, ix_gastos_categoria_id | 0 | - |
| Q3-expenses-category-avg-p1 | data | 1.03 | 84 | ix_gastos_grupo_fecha, ix_gastos_categoria_id | 51 | - |
| Q3-expenses-category-avg-mid | count | 1.01 | 84 | ix_gastos_grupo_fecha, ix_gastos_categoria_id | 0 | - |
| Q3-expenses-category-avg-mid | data | 1.03 | 84 | ix_gastos_grupo_fecha, ix_gastos_categoria_id | 51 | - |
| Q4-expenses-amount-avg-p1 | count | 0.79 | 1216 | ix_gastos_grupo_fecha | 0 | - |
| Q4-expenses-amount-avg-p1 | data | 0.89 | 1216 | ix_gastos_grupo_fecha | 1084 | - |
| Q4-expenses-created-avg-p1 | count | 0.75 | 1216 | ix_gastos_grupo_fecha | 0 | - |
| Q4-expenses-created-avg-p1 | data | 0.89 | 1216 | ix_gastos_grupo_fecha | 1084 | - |
| Q5-expenses-range-avg-p1 | count | 0.09 | 106 | ix_gastos_grupo_fecha | 0 | - |
| Q5-expenses-range-avg-p1 | data | 0.05 | 25 | ix_gastos_grupo_fecha | 21 | - |
| Q6-settlements-amount-avg-p1 | count | 0.23 | 404 | ix_liquidaciones_grupo_id | 0 | - |
| Q6-settlements-amount-avg-p1 | data | 0.29 | 404 | ix_liquidaciones_grupo_id | 360 | - |
| Q6-settlements-status-avg-p1 | count | 0.22 | 404 | ix_liquidaciones_grupo_id | 0 | - |
| Q6-settlements-status-avg-p1 | data | 0.33 | 404 | ix_liquidaciones_grupo_id | 360 | - |
| Q7-settlements-pending-avg-p1 | count | 0.23 | 404 | ix_liquidaciones_grupo_id | 0 | - |
| Q7-settlements-pending-avg-p1 | data | 0.29 | 404 | ix_liquidaciones_grupo_id | 216 | - |
| Q7-settlements-pending-avg-mid | count | 0.23 | 404 | ix_liquidaciones_grupo_id | 0 | - |
| Q7-settlements-pending-avg-mid | data | 0.34 | 404 | ix_liquidaciones_grupo_id | 216 | - |
| Q7-settlements-closed-avg-p1 | count | 0.23 | 404 | ix_liquidaciones_grupo_id | 0 | - |
| Q7-settlements-closed-avg-p1 | data | 0.27 | 404 | ix_liquidaciones_grupo_id | 144 | - |
| Q7-settlements-single-status-avg-p1 | count | 0.20 | 404 | ix_liquidaciones_grupo_id | 0 | - |
| Q7-settlements-single-status-avg-p1 | data | 0.23 | 404 | ix_liquidaciones_grupo_id | 71 | - |
| Q8-settlements-parties-avg-p1 | count | 0.08 | 4 | ix_liquidaciones_de_para, ix_liquidaciones_grupo_id | 0 | - |
| Q8-settlements-parties-avg-p1 | data | 0.11 | 4 | ix_liquidaciones_de_para, ix_liquidaciones_grupo_id | 0 | - |
| Q3-expenses-paid-by-hot-p1 | count | 6.08 | 5049 | ix_gastos_pagado_por, ix_gastos_grupo_fecha | 0 | - |
| Q3-expenses-paid-by-hot-p1 | data | 0.12 | 308 | ix_gastos_grupo_fecha | 21 | - |
| Q8-settlements-user-only-p1 | count | 0.13 | 226 | ix_liquidaciones_de_para | 0 | - |
| Q8-settlements-user-only-p1 | data | 0.17 | 226 | ix_liquidaciones_de_para | 180 | - |
| Q9-participations-by-expense-p1 | count | 0.03 | 4 | uq_participaciones_gasto_gasto_usuario | 0 | - |
| Q9-participations-by-expense-p1 | data | 0.03 | 4 | uq_participaciones_gasto_gasto_usuario | 3 | - |
| Q9-participations-by-expense-batch | data | 0.15 | 322 | uq_participaciones_gasto_gasto_usuario | 0 | - |
| Q9-participations-by-user-p1 | count | 6.82 | 6824 | ix_participaciones_gasto_usuario_id | 0 | - |
| Q9-participations-by-user-p1 | data | 7.74 | 6824 | ix_participaciones_gasto_usuario_id | 15450 | - |
| Q9-participations-by-group-avg-p1 | count | 7.17 | 5955 | ix_gastos_grupo_fecha, uq_participaciones_gasto_gasto_usuario | 3252 | - |
| Q9-participations-by-group-avg-p1 | data | 7.32 | 5964 | ix_gastos_grupo_fecha, uq_participaciones_gasto_gasto_usuario | 3252 | - |
| Q9-participations-by-group-hot-p1 | count | 199.97 | 17422 | ix_gastos_grupo_fecha | 162009 | participaciones_gasto |
| Q9-participations-by-group-hot-p1 | data | 74.97 | 17492 | - | 162009 | participaciones_gasto, gastos |
| Q10-groups-by-member-p1 | count | 0.09 | 6 | ix_miembros_grupo_usuario_id | 1 | grupos_hogar |
| Q10-groups-by-member-p1 | data | 0.10 | 6 | ix_miembros_grupo_usuario_id | 1 | grupos_hogar |
| Q10-groups-by-member-mid | count | 0.09 | 6 | ix_miembros_grupo_usuario_id | 1 | grupos_hogar |
| Q10-groups-by-member-mid | data | 0.10 | 6 | ix_miembros_grupo_usuario_id | 1 | grupos_hogar |
| Q10-groups-list-created-by-p1 | count | 0.02 | 3 | - | 0 | grupos_hogar |
| Q10-groups-list-created-by-p1 | data | 0.02 | 3 | - | 1 | grupos_hogar |
| Q11-categories-p1 | count | 0.01 | 1 | - | 0 | categorias_gasto |
| Q11-categories-p1 | data | 0.02 | 1 | - | 20 | categorias_gasto |
| Q12-users-list-p1 | data | 0.50 | 43 | - | 2000 | users |
| Q12-users-list-p1 | count | 0.17 | 43 | - | 0 | users |
| Q12-users-list-mid | data | 2.03 | 43 | - | 2000 | users |
| Q12-users-list-mid | count | 0.18 | 43 | - | 0 | users |
| Q12-users-list-name | data | 0.57 | 43 | - | 2000 | users |
| Q12-users-list-name | count | 0.17 | 43 | - | 0 | users |
