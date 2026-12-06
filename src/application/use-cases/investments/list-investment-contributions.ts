import type { InvestmentContributionRecord } from "../../../domain/entities/investment-contribution-record.js";
import { Permission } from "../../../domain/permissions.js";
import type {
    IInvestmentContributionRepository,
    InvestmentContributionSortField,
} from "../../../domain/repositories/investment-contribution-repository.js";
import type { Page, PageQuery, SortQuery } from "../../../domain/repositories/pagination.js";
import type { AuthenticatedContext } from "../../request-context.js";
import { authorizeInvestment } from "./investment-access.js";
import type { InvestmentAccessRepositories } from "./investment-access.js";

export class ListInvestmentContributions {
    constructor(
        private readonly access: InvestmentAccessRepositories,
        private readonly contributions: IInvestmentContributionRepository,
    ) {}

    async execute(input: {
        context: AuthenticatedContext;
        investmentId: string;
        userId?: string;
        query: PageQuery & SortQuery<InvestmentContributionSortField>;
    }): Promise<Page<InvestmentContributionRecord>> {
        const { resource } = await authorizeInvestment(
            this.access,
            input.context,
            input.investmentId,
            Permission.RESOURCE_READ,
        );
        return this.contributions.search({
            ...input.query,
            investmentId: resource.investment.id,
            userId: input.userId,
        });
    }
}
