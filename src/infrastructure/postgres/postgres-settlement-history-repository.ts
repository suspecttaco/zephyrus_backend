import type { SettlementTransition } from "../../domain/entities/settlement-transition.js";
import type { ISettlementHistoryRepository } from "../../domain/repositories/settlement-history-repository.js";
import { PostgresRepository } from "./postgres-repository.js";
import { toSettlementTransition, toSettlementTransitionRow } from "./row-mappers.js";
import { settlementHistorySchema } from "./schemas/index.js";
import { isUuid } from "./uuid.js";

export class PostgresSettlementHistoryRepository extends PostgresRepository implements ISettlementHistoryRepository {
    append(entry: SettlementTransition): Promise<void> {
        return this.guard(async () => {
            await this.manager.getRepository(settlementHistorySchema).insert(toSettlementTransitionRow(entry));
        });
    }

    findBySettlement(settlementId: string): Promise<SettlementTransition[]> {
        if (!isUuid(settlementId)) return Promise.resolve([]);
        return this.guard(async () => {
            const rows = await this.manager
                .getRepository(settlementHistorySchema)
                .createQueryBuilder("h")
                .where("h.liquidacion_id = :settlementId", { settlementId })
                .orderBy("h.creado_en", "ASC")
                .addOrderBy("h.seq", "ASC")
                .getMany();
            return rows.map(toSettlementTransition);
        });
    }

    findById(id: string): Promise<SettlementTransition | null> {
        if (!isUuid(id)) return Promise.resolve(null);
        return this.guard(async () => {
            const row = await this.manager.getRepository(settlementHistorySchema).findOne({ where: { id } });
            return row ? toSettlementTransition(row) : null;
        });
    }

    findCreatedBetween(after: Date, before: Date): Promise<SettlementTransition[]> {
        return this.guard(async () => {
            const rows = await this.manager
                .getRepository(settlementHistorySchema)
                .createQueryBuilder("h")
                .where("h.creado_en >= :after AND h.creado_en < :before", { after, before })
                .orderBy("h.creado_en", "ASC")
                .addOrderBy("h.seq", "ASC")
                .getMany();
            return rows.map(toSettlementTransition);
        });
    }
}
