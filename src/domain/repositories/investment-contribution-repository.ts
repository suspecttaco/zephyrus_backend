import type { InvestmentContributionRecord } from "../entities/investment-contribution-record.js";
import type { Page, PageQuery, SortQuery } from "./pagination.js";

export type InvestmentContributionSortField = "id" | "amountInCents" | "createdAt";

export interface InvestmentContributionSearchQuery extends PageQuery, SortQuery<InvestmentContributionSortField> {
    investmentId: string;
    userId?: string;
}

export interface IInvestmentContributionRepository {
    search(query: InvestmentContributionSearchQuery): Promise<Page<InvestmentContributionRecord>>;
    save(contribution: InvestmentContributionRecord): Promise<void>;
}
