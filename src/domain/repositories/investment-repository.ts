import type { Investment } from "../entities/investment.js";
import type { InvestmentStatus } from "../enums.js";
import type { Page, PageQuery, SortQuery } from "./pagination.js";

export type InvestmentSortField = "id" | "name" | "investedInCents" | "createdAt";

export interface InvestmentSearchQuery extends PageQuery, SortQuery<InvestmentSortField> {
    groupId?: string;
    status?: InvestmentStatus;
}

export interface IInvestmentRepository {
    findById(id: string): Promise<Investment | null>;
    findByGroup(groupId: string): Promise<Investment[]>;
    search(query: InvestmentSearchQuery): Promise<Page<Investment>>;
    save(investment: Investment): Promise<void>;
}
