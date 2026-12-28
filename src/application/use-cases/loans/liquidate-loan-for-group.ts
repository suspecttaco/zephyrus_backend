import { DomainEventType } from "../../../domain/domain-event-types.js";
import type { Loan } from "../../../domain/entities/loan.js";
import { ForbiddenError } from "../../../domain/errors.js";
import { Permission, canInGroup } from "../../../domain/permissions.js";
import type { ILoanPaymentRepository } from "../../../domain/repositories/loan-payment-repository.js";
import type { CrossBalanceLedger } from "../../cross-balance-ledger.js";
import { noopDomainEventRecorder } from "../../domain-event-recorder.js";
import type { DomainEventRecorder } from "../../domain-event-recorder.js";
import { authorizeInGroup, permissionForOwnership } from "../../guards/authorize-in-group.js";
import type { AuthenticatedContext } from "../../request-context.js";
import type { UnitOfWork } from "../../unit-of-work.js";
import { authorizeLoan, reloadLoanLocked } from "./loan-access.js";
import type { LoanAccessRepositories } from "./loan-access.js";
import { payLoan } from "./loan-payment-flow.js";

export class LiquidateLoanForGroup {
    constructor(
        private readonly access: LoanAccessRepositories,
        private readonly payments: ILoanPaymentRepository,
        private readonly ledger: CrossBalanceLedger,
        private readonly unitOfWork: UnitOfWork,
        private readonly domainEvents: DomainEventRecorder = noopDomainEventRecorder,
    ) {}

    execute(input: { context: AuthenticatedContext; loanId: string }): Promise<Loan> {
        const { context } = input;
        const actor = context.ownerUserId.toLowerCase();
        // Libera quien prestó; un gestor del hogar puede hacerlo por él. El prestatario no puede declararse libre.
        const permissionFor = (loan: Loan) => permissionForOwnership(loan.lenderId === actor);

        return this.unitOfWork.run(async () => {
            const { resource } = await authorizeLoan(this.access, context, input.loanId, permissionFor);
            const loan = await reloadLoanLocked(this.access, resource.loan);
            await this.ledger.lock(loan.groupId);
            const { role } = await authorizeInGroup({
                context,
                groupId: loan.groupId,
                permission: permissionFor(loan),
                groups: this.access.groups,
                memberships: this.access.memberships,
            });
            if (loan.lenderId !== actor && !canInGroup(role, Permission.RESOURCE_MANAGE)) {
                throw new ForbiddenError("forbidden");
            }

            // El saldo se lee tras el bloqueo: un abono concurrente ya lo redujo y una liquidación previa lo dejó en 0.
            await payLoan(
                {
                    loans: this.access.loans,
                    payments: this.payments,
                    ledger: this.ledger,
                    domainEvents: this.domainEvents,
                },
                { context, loan, amount: loan.remainingBalance, eventType: DomainEventType.LOAN_LIQUIDATED },
            );
            return loan;
        });
    }
}
