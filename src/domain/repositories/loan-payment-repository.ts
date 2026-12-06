import type { LoanPayment } from "../entities/loan-payment.js";
import type { Page, PageQuery, SortQuery } from "./pagination.js";

export type LoanPaymentSortField = "id" | "amountInCents" | "createdAt";

export interface LoanPaymentSearchQuery extends PageQuery, SortQuery<LoanPaymentSortField> {
    loanId: string;
}

export interface ILoanPaymentRepository {
    search(query: LoanPaymentSearchQuery): Promise<Page<LoanPayment>>;
    findByLoan(loanId: string): Promise<LoanPayment[]>;
    // Todos los abonos del hogar (incluye liquidaciones), por creación ascendente y desempate por id.
    findByGroup(groupId: string): Promise<LoanPayment[]>;
    save(payment: LoanPayment): Promise<void>;
}
