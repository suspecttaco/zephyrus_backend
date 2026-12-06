# Index decision

Profile: standard. Each candidate is created alone in a copy of the performance database, followed by VACUUM ANALYZE.
Adoption rule: baseline above 25 ms, or a Sort over 10000 rows, or over 5000 buffers; and the candidate cuts the median by 40 % or removes the Sort and is used by the plan; and a 20 000-row insert costs at most 25 % more (median of 3).

| Candidate | Index                                   | Worst entry in its family        | Median before ms | Median after ms | Reduction | Sort rows before / after | Buffers before / after | Insert cost | Adopted | Count query ms before / after (informational) |
| --------- | --------------------------------------- | -------------------------------- | ---------------: | --------------: | --------: | ------------------------ | ---------------------- | ----------: | ------- | --------------------------------------------- |
| C1        | ix_gastos_grupo_activos_fecha           | Q1-expenses-default-hot-worst    |            55.67 |           55.49 |       0 % | 54003 / 54003            | 6237 / 6451            |         5 % | no      | 15.14 / 5.31 (Q1-expenses-default-hot-mid)    |
| C2        | ix_gastos_grupo_categoria_activos_fecha | Q3-expenses-category-hot-mid     |             0.55 |            0.07 |      88 % | 102 / 0                  | 2277 / 103             |         6 % | no      | 5.11 / 0.31 (Q3-expenses-category-hot-p1)     |
| C3        | ix_liquidaciones_grupo_estado_activos   | Q7-settlements-pending-hot-mid   |             6.99 |            7.45 |      -7 % | 10729 / 10729            | 1978 / 1978            |         4 % | no      | 4.65 / 1.32 (Q7-settlements-pending-hot-p1)   |
| C4        | ix_liquidaciones_grupo_activos_creado   | Q6-settlements-default-hot-worst |            19.44 |           19.75 |      -2 % | 17999 / 17999            | 1978 / 1978            |         5 % | no      | 4.65 / 4.58 (Q7-settlements-pending-hot-p1)   |

Insert baseline (20 000 rows, median of 3): gastos 621 ms, liquidaciones 832 ms.
