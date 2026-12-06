import type { LoanPayment } from "../../../domain/entities/loan-payment.js";
import { Permission } from "../../../domain/permissions.js";
import type {
    ILoanPaymentRepository,
    LoanPaymentSortField,
} from "../../../domain/repositories/loan-payment-repository.js";
import type { Page, PageQuery, SortQuery } from "../../../domain/repositories/pagination.js";
import type { AuthenticatedContext } from "../../request-context.js";
import { authorizeLoan } from "./loan-access.js";
import type { LoanAccessRepositories } from "./loan-access.js";

export class ListLoanPayments {
    constructor(
        private readonly access: LoanAccessRepositories,
        private readonly payments: ILoanPaymentRepository,
    ) {}

    async execute(input: {
        context: AuthenticatedContext;
        loanId: string;
        query: PageQuery & SortQuery<LoanPaymentSortField>;
    }): Promise<Page<LoanPayment>> {
        const { resource } = await authorizeLoan(
            this.access,
            input.context,
            input.loanId,
            () => Permission.RESOURCE_READ,
        );
        return this.payments.search({ ...input.query, loanId: resource.loan.id });
    }
}
