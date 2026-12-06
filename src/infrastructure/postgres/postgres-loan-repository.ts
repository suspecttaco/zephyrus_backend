import type { Loan } from "../../domain/entities/loan.js";
import type { ILoanRepository, LoanSearchQuery, LoanSortField } from "../../domain/repositories/loan-repository.js";
import type { Page } from "../../domain/repositories/pagination.js";
import { applyOrder, pageWithTotal } from "./pagination.js";
import { PostgresRepository } from "./postgres-repository.js";
import { toLoan, toLoanRow } from "./row-mappers.js";
import { loanSchema } from "./schemas/index.js";
import { isUuid } from "./uuid.js";

const SORT_COLUMNS: Readonly<Record<LoanSortField, string>> = {
    id: "p.id",
    amountInCents: "p.monto_centavos",
    status: "p.estado",
    createdAt: "p.creado_en",
};

export class PostgresLoanRepository extends PostgresRepository implements ILoanRepository {
    findById(id: string): Promise<Loan | null> {
        if (!isUuid(id)) return Promise.resolve(null);
        return this.guard(async () => {
            const row = await this.manager.getRepository(loanSchema).findOne({ where: { id: id.toLowerCase() } });
            return row ? toLoan(row) : null;
        });
    }

    findByGroup(groupId: string): Promise<Loan[]> {
        if (!isUuid(groupId)) return Promise.resolve([]);
        return this.guard(async () => {
            const rows = await this.manager
                .getRepository(loanSchema)
                .createQueryBuilder("p")
                .where("p.grupo_id = :groupId", { groupId })
                .orderBy("p.seq", "ASC")
                .getMany();
            return rows.map(toLoan);
        });
    }

    search(query: LoanSearchQuery): Promise<Page<Loan>> {
        const uuidFilters = [query.groupId, query.lenderId, query.borrowerId, query.partyUserId];
        if (uuidFilters.some((value) => value !== undefined && !isUuid(value))) {
            return Promise.resolve({ items: [], total: 0 });
        }
        return this.guard(async () => {
            const builder = this.manager.getRepository(loanSchema).createQueryBuilder("p").where("TRUE");
            if (query.groupId !== undefined) builder.andWhere("p.grupo_id = :groupId", { groupId: query.groupId });
            if (query.lenderId !== undefined) {
                builder.andWhere("p.prestamista_id = :lenderId", { lenderId: query.lenderId });
            }
            if (query.borrowerId !== undefined) {
                builder.andWhere("p.prestatario_id = :borrowerId", { borrowerId: query.borrowerId });
            }
            if (query.status !== undefined) builder.andWhere("p.estado = :status", { status: query.status });
            if (query.partyUserId !== undefined) {
                builder.andWhere("(p.prestamista_id = :party OR p.prestatario_id = :party)", {
                    party: query.partyUserId,
                });
            }
            applyOrder(builder, SORT_COLUMNS[query.sortBy ?? "createdAt"], "p.seq", query.order ?? "desc");
            return pageWithTotal(builder, query, toLoan);
        });
    }

    // Las columnas inmutables (hogar, partes, monto, descripcion, fechas de alta) no se reescriben nunca.
    save(loan: Loan): Promise<void> {
        return this.guard(async () => {
            await this.manager
                .createQueryBuilder()
                .insert()
                .into(loanSchema)
                .values(toLoanRow(loan))
                .orUpdate(["saldo_centavos", "estado", "liquidado_en", "liquidado_por", "actualizado_en"], ["id"])
                .updateEntity(false)
                .execute();
        });
    }
}
