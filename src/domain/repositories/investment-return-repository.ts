import type { InvestmentReturnRecord } from "../entities/investment-return-record.js";
import type { Page, PageQuery, SortQuery } from "./pagination.js";

export type InvestmentReturnSortField = "id" | "amountInCents" | "createdAt";

export interface InvestmentReturnSearchQuery extends PageQuery, SortQuery<InvestmentReturnSortField> {
    investmentId: string;
}

export interface IInvestmentReturnRepository {
    search(query: InvestmentReturnSearchQuery): Promise<Page<InvestmentReturnRecord>>;
    save(investmentReturn: InvestmentReturnRecord): Promise<void>;
}
