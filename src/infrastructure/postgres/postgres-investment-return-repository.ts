import type { InvestmentReturnRecord } from "../../domain/entities/investment-return-record.js";
import type {
    IInvestmentReturnRepository,
    InvestmentReturnSearchQuery,
    InvestmentReturnSortField,
} from "../../domain/repositories/investment-return-repository.js";
import type { Page } from "../../domain/repositories/pagination.js";
import { applyOrder, pageWithTotal } from "./pagination.js";
import { PostgresRepository } from "./postgres-repository.js";
import { toInvestmentReturn, toInvestmentReturnRow } from "./row-mappers.js";
import { investmentReturnSchema } from "./schemas/index.js";
import { isUuid } from "./uuid.js";

const SORT_COLUMNS: Readonly<Record<InvestmentReturnSortField, string>> = {
    id: "r.id",
    amountInCents: "r.monto_centavos",
    createdAt: "r.creado_en",
};

export class PostgresInvestmentReturnRepository extends PostgresRepository implements IInvestmentReturnRepository {
    search(query: InvestmentReturnSearchQuery): Promise<Page<InvestmentReturnRecord>> {
        if (!isUuid(query.investmentId)) return Promise.resolve({ items: [], total: 0 });
        return this.guard(async () => {
            const builder = this.manager
                .getRepository(investmentReturnSchema)
                .createQueryBuilder("r")
                .where("r.inversion_id = :investmentId", { investmentId: query.investmentId });
            applyOrder(builder, SORT_COLUMNS[query.sortBy ?? "createdAt"], "r.seq", query.order ?? "desc");
            return pageWithTotal(builder, query, toInvestmentReturn);
        });
    }

    save(investmentReturn: InvestmentReturnRecord): Promise<void> {
        return this.guard(async () => {
            await this.manager.getRepository(investmentReturnSchema).insert(toInvestmentReturnRow(investmentReturn));
        });
    }
}
