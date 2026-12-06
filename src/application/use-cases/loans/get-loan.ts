import type { Loan } from "../../../domain/entities/loan.js";
import { Permission } from "../../../domain/permissions.js";
import type { AuthenticatedContext } from "../../request-context.js";
import { authorizeLoan } from "./loan-access.js";
import type { LoanAccessRepositories } from "./loan-access.js";

export class GetLoan {
    constructor(private readonly access: LoanAccessRepositories) {}

    async execute(input: { context: AuthenticatedContext; loanId: string }): Promise<Loan> {
        const { resource } = await authorizeLoan(
            this.access,
            input.context,
            input.loanId,
            () => Permission.RESOURCE_READ,
        );
        return resource.loan;
    }
}
