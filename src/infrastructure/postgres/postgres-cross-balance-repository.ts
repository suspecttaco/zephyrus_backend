import type { CrossBalanceDelta } from "../../domain/cross-balance-deltas.js";
import { byPair } from "../../domain/cross-balance-deltas.js";
import type { CrossBalance } from "../../domain/entities/cross-balance.js";
import type { CrossBalancePair, ICrossBalanceRepository } from "../../domain/repositories/cross-balance-repository.js";
import { PostgresRepository } from "./postgres-repository.js";
import { toCrossBalance } from "./row-mappers.js";
import type { CrossBalanceRow } from "./schemas/cross-balance-schema.js";
import { crossBalanceSchema } from "./schemas/index.js";
import { centsTransformer } from "./value-transformers.js";
import { isUuid } from "./uuid.js";

const APPLY_DELTA = `INSERT INTO "saldos_cruzados" ("grupo_id", "usuario_a_id", "usuario_b_id", "monto_centavos", "actualizado_en")
VALUES ($1, $2, $3, $4, $5)
ON CONFLICT ("grupo_id", "usuario_a_id", "usuario_b_id")
DO UPDATE SET "monto_centavos" = "saldos_cruzados"."monto_centavos" + EXCLUDED."monto_centavos",
              "actualizado_en" = EXCLUDED."actualizado_en"`;

type RawCrossBalanceRow = Omit<CrossBalanceRow, "monto_centavos"> & { monto_centavos: string };

const LOCK_GROUP = `SELECT "id" FROM "grupos_hogar" WHERE "id" = $1 FOR UPDATE`;

export class PostgresCrossBalanceRepository extends PostgresRepository implements ICrossBalanceRepository {
    findByGroup(groupId: string): Promise<CrossBalance[]> {
        if (!isUuid(groupId)) return Promise.resolve([]);
        return this.guard(async () => {
            const rows = await this.manager.getRepository(crossBalanceSchema).find({ where: { grupo_id: groupId } });
            return rows.map(toCrossBalance);
        });
    }

    async lockGroup(groupId: string): Promise<void> {
        if (!isUuid(groupId)) return;
        await this.guard(() => this.manager.query(LOCK_GROUP, [groupId]));
    }

    findPairsForUpdate(groupId: string, pairs: readonly CrossBalancePair[]): Promise<CrossBalance[]> {
        if (!isUuid(groupId) || pairs.length === 0) return Promise.resolve([]);
        return this.guard(async () => {
            const params: unknown[] = [groupId];
            const tuples = pairs.map((pair) => {
                params.push(pair.userAId, pair.userBId);
                return "($" + String(params.length - 1) + ", $" + String(params.length) + ")";
            });
            const rows: RawCrossBalanceRow[] = await this.manager.query(
                `SELECT * FROM "saldos_cruzados" WHERE "grupo_id" = $1 AND ("usuario_a_id", "usuario_b_id") IN (${tuples.join(", ")}) ORDER BY "usuario_a_id", "usuario_b_id" FOR UPDATE`,
                params,
            );
            return rows.map((row) =>
                toCrossBalance({ ...row, monto_centavos: centsTransformer.from(row.monto_centavos) as number }),
            );
        });
    }

    // El incremento se resuelve en SQL, no leyendo y sumando en Node, para no perder actualizaciones concurrentes; el
    // orden ascendente de par es el que 10.3 necesita para bloquear sin interbloqueos.
    applyDeltas(groupId: string, deltas: readonly CrossBalanceDelta[]): Promise<void> {
        if (deltas.length === 0) return Promise.resolve();
        return this.guard(async () => {
            const now = new Date();
            for (const delta of [...deltas].sort(byPair)) {
                await this.manager.query(APPLY_DELTA, [
                    groupId,
                    delta.userAId,
                    delta.userBId,
                    delta.amount.amountInCents,
                    now,
                ]);
            }
        });
    }
}
