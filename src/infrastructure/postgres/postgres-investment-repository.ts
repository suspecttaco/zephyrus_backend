import type { Investment } from "../../domain/entities/investment.js";
import type {
    IInvestmentRepository,
    InvestmentSearchQuery,
    InvestmentSortField,
} from "../../domain/repositories/investment-repository.js";
import type { Page } from "../../domain/repositories/pagination.js";
import { applyOrder, pageWithTotal } from "./pagination.js";
import { PostgresRepository } from "./postgres-repository.js";
import { toInvestment, toInvestmentRow } from "./row-mappers.js";
import { investmentSchema } from "./schemas/index.js";
import { isUuid } from "./uuid.js";

const SORT_COLUMNS: Readonly<Record<InvestmentSortField, string>> = {
    id: "i.id",
    name: "i.nombre",
    investedInCents: "i.invertido_centavos",
    createdAt: "i.creado_en",
};

export class PostgresInvestmentRepository extends PostgresRepository implements IInvestmentRepository {
    findById(id: string): Promise<Investment | null> {
        if (!isUuid(id)) return Promise.resolve(null);
        return this.guard(async () => {
            const row = await this.manager.getRepository(investmentSchema).findOne({ where: { id: id.toLowerCase() } });
            return row ? toInvestment(row) : null;
        });
    }

    findByGroup(groupId: string): Promise<Investment[]> {
        if (!isUuid(groupId)) return Promise.resolve([]);
        return this.guard(async () => {
            const rows = await this.manager
                .getRepository(investmentSchema)
                .createQueryBuilder("i")
                .where("i.grupo_id = :groupId", { groupId })
                .orderBy("i.seq", "ASC")
                .getMany();
            return rows.map(toInvestment);
        });
    }

    search(query: InvestmentSearchQuery): Promise<Page<Investment>> {
        if (query.groupId !== undefined && !isUuid(query.groupId)) return Promise.resolve({ items: [], total: 0 });
        return this.guard(async () => {
            const builder = this.manager.getRepository(investmentSchema).createQueryBuilder("i").where("TRUE");
            if (query.groupId !== undefined) builder.andWhere("i.grupo_id = :groupId", { groupId: query.groupId });
            if (query.status !== undefined) builder.andWhere("i.estado = :status", { status: query.status });
            applyOrder(builder, SORT_COLUMNS[query.sortBy ?? "createdAt"], "i.seq", query.order ?? "desc");
            return pageWithTotal(builder, query, toInvestment);
        });
    }

    // Las columnas inmutables (hogar, nombre, rendimiento esperado, fechas de alta) no se reescriben nunca.
    save(investment: Investment): Promise<void> {
        return this.guard(async () => {
            await this.manager
                .createQueryBuilder()
                .insert()
                .into(investmentSchema)
                .values(toInvestmentRow(investment))
                .orUpdate(["invertido_centavos", "rendimiento_total_centavos", "estado", "actualizado_en"], ["id"])
                .updateEntity(false)
                .execute();
        });
    }
}
