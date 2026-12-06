import type { InvestmentReturnRecord } from "../../../domain/entities/investment-return-record.js";
import { Permission } from "../../../domain/permissions.js";
import type {
    IInvestmentReturnRepository,
    InvestmentReturnSortField,
} from "../../../domain/repositories/investment-return-repository.js";
import type { Page, PageQuery, SortQuery } from "../../../domain/repositories/pagination.js";
import type { AuthenticatedContext } from "../../request-context.js";
import { authorizeInvestment } from "./investment-access.js";
import type { InvestmentAccessRepositories } from "./investment-access.js";

export class ListInvestmentReturns {
    constructor(
        private readonly access: InvestmentAccessRepositories,
        private readonly returns: IInvestmentReturnRepository,
    ) {}

    async execute(input: {
        context: AuthenticatedContext;
        investmentId: string;
        query: PageQuery & SortQuery<InvestmentReturnSortField>;
    }): Promise<Page<InvestmentReturnRecord>> {
        const { resource } = await authorizeInvestment(
            this.access,
            input.context,
            input.investmentId,
            Permission.RESOURCE_READ,
        );
        return this.returns.search({ ...input.query, investmentId: resource.investment.id });
    }
}
