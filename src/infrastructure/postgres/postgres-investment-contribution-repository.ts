import type { InvestmentContributionRecord } from "../../domain/entities/investment-contribution-record.js";
import type {
    IInvestmentContributionRepository,
    InvestmentContributionSearchQuery,
    InvestmentContributionSortField,
} from "../../domain/repositories/investment-contribution-repository.js";
import type { Page } from "../../domain/repositories/pagination.js";
import { applyOrder, pageWithTotal } from "./pagination.js";
import { PostgresRepository } from "./postgres-repository.js";
import { toInvestmentContribution, toInvestmentContributionRow } from "./row-mappers.js";
import { investmentContributionSchema } from "./schemas/index.js";
import { isUuid } from "./uuid.js";

const SORT_COLUMNS: Readonly<Record<InvestmentContributionSortField, string>> = {
    id: "a.id",
    amountInCents: "a.monto_centavos",
    createdAt: "a.creado_en",
};

export class PostgresInvestmentContributionRepository
    extends PostgresRepository
    implements IInvestmentContributionRepository
{
    search(query: InvestmentContributionSearchQuery): Promise<Page<InvestmentContributionRecord>> {
        if (!isUuid(query.investmentId) || (query.userId !== undefined && !isUuid(query.userId))) {
            return Promise.resolve({ items: [], total: 0 });
        }
        return this.guard(async () => {
            const builder = this.manager
                .getRepository(investmentContributionSchema)
                .createQueryBuilder("a")
                .where("a.inversion_id = :investmentId", { investmentId: query.investmentId });
            if (query.userId !== undefined) builder.andWhere("a.usuario_id = :userId", { userId: query.userId });
            applyOrder(builder, SORT_COLUMNS[query.sortBy ?? "createdAt"], "a.seq", query.order ?? "desc");
            return pageWithTotal(builder, query, toInvestmentContribution);
        });
    }

    save(contribution: InvestmentContributionRecord): Promise<void> {
        return this.guard(async () => {
            await this.manager
                .getRepository(investmentContributionSchema)
                .insert(toInvestmentContributionRow(contribution));
        });
    }
}
