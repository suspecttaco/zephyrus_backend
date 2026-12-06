import type { Loan } from "../entities/loan.js";
import type { LoanStatus } from "../enums.js";
import type { Page, PageQuery, SortQuery } from "./pagination.js";

export type LoanSortField = "id" | "amountInCents" | "status" | "createdAt";

export interface LoanSearchQuery extends PageQuery, SortQuery<LoanSortField> {
    groupId?: string;
    lenderId?: string;
    borrowerId?: string;
    status?: LoanStatus;
    // Prestamista o prestatario: las comprobaciones de baja preguntan por cualquiera de las dos partes.
    partyUserId?: string;
}

export interface ILoanRepository {
    findById(id: string): Promise<Loan | null>;
    findByGroup(groupId: string): Promise<Loan[]>;
    search(query: LoanSearchQuery): Promise<Page<Loan>>;
    save(loan: Loan): Promise<void>;
}
