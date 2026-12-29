import { randomUUID } from "node:crypto";
import { DomainEventType } from "../../../domain/domain-event-types.js";
import { PersonalDebt } from "../../../domain/entities/personal-debt.js";
import type { MovementCategory } from "../../../domain/enums.js";
import { AccountType, MovementType, PersonalDebtOrigin } from "../../../domain/enums.js";
import {
    BusinessConflictError,
    CashLoanAccountTypeError,
    IdempotencyConflictError,
    NotFoundError,
    UnprocessableEntityError,
    UniqueConstraintViolationError,
} from "../../../domain/errors.js";
import type { CivilDate } from "../../../domain/civil-date.js";
import type { IAccountRepository } from "../../../domain/repositories/account-repository.js";
import type { IContactRepository } from "../../../domain/repositories/contact-repository.js";
import type { IInstallmentPurchaseRepository } from "../../../domain/repositories/installment-purchase-repository.js";
import type { IMovementRepository } from "../../../domain/repositories/movement-repository.js";
import type { IPersonalDebtRepository } from "../../../domain/repositories/personal-debt-repository.js";
import { requireUpcomingDueDate } from "../../debt-due-date.js";
import { fixedTimeZoneResolver, type TimeZoneResolver } from "../../time-zone-resolver.js";
import { noopDomainEventRecorder } from "../../domain-event-recorder.js";
import type { DomainEventRecorder } from "../../domain-event-recorder.js";
import { personalDebtSnapshot } from "../../event-snapshots.js";
import { lockAccounts } from "../../guards/lock-accounts.js";
import { requireOwnedAccount } from "../../require-owned-account.js";
import { requireOwnedContact } from "../../require-owned-contact.js";
import type { RequestContext } from "../../request-context.js";
import { directUnitOfWork } from "../../unit-of-work.js";
import type { UnitOfWork } from "../../unit-of-work.js";
import type { RegisterMovement } from "../register-movement.js";
import {
    assertHasCollectionAccount,
    assertOpenCapacity,
    describeDebtMovement,
    fingerprintOf,
    isCollectionAccount,
} from "./debt-rules.js";
import { DEFAULT_RESOURCE_LIMITS } from "../../resource-limits.js";
import type { ResourceLimits } from "../../resource-limits.js";

export type CreatePersonalDebtSource =
    | { type: "MOVEMENT"; movementId: string }
    | {
          type: "NEW_EXPENSE";
          accountId: string;
          spentInCents: number;
          category?: MovementCategory;
          description: string;
          date?: Date;
      }
    | { type: "INSTALLMENT_PURCHASE"; installmentPurchaseId: string }
    | { type: "CASH_LOAN"; accountId: string; date?: Date };

export interface CreatePersonalDebtInput {
    context: RequestContext;
    contactId: string;
    concept: string;
    amountInCents: number;
    source: CreatePersonalDebtSource;
    dueDate?: string;
    idempotencyKey?: string;
}

export interface CreatePersonalDebtResult {
    debt: PersonalDebt;
    replayed: boolean;
}

export class CreatePersonalDebt {
    constructor(
        private readonly debts: IPersonalDebtRepository,
        private readonly contacts: IContactRepository,
        private readonly accounts: IAccountRepository,
        private readonly movements: IMovementRepository,
        private readonly purchases: IInstallmentPurchaseRepository,
        private readonly registerMovement: RegisterMovement,
        private readonly unitOfWork: UnitOfWork = directUnitOfWork,
        private readonly domainEvents: DomainEventRecorder = noopDomainEventRecorder,
        private readonly now: () => Date = () => new Date(),
        private readonly limits: ResourceLimits = DEFAULT_RESOURCE_LIMITS,
        private readonly zones: TimeZoneResolver = fixedTimeZoneResolver(),
    ) {}

    async execute(input: CreatePersonalDebtInput): Promise<CreatePersonalDebtResult> {
        const fingerprint = input.idempotencyKey === undefined ? null : fingerprintOf(this.body(input));
        try {
            return await this.unitOfWork.run(async () => {
                const replay = await this.replayOf(input, fingerprint);
                if (replay) return { debt: replay, replayed: true };
                return { debt: await this.create(input, fingerprint), replayed: false };
            });
        } catch (error) {
            // Dos altas simultáneas con la misma clave: el índice único deja ganar a una y la otra relee su resultado.
            if (error instanceof UniqueConstraintViolationError && input.idempotencyKey !== undefined) {
                const winner = await this.replayOf(input, fingerprint);
                if (winner) return { debt: winner, replayed: true };
            }
            throw error;
        }
    }

    private body(input: CreatePersonalDebtInput): unknown {
        return {
            contactId: input.contactId,
            concept: input.concept.trim(),
            amountInCents: input.amountInCents,
            source: input.source,
            ...(input.dueDate === undefined ? {} : { dueDate: input.dueDate }),
        };
    }

    private async replayOf(input: CreatePersonalDebtInput, fingerprint: string | null): Promise<PersonalDebt | null> {
        if (input.idempotencyKey === undefined) return null;
        const existing = await this.debts.findByIdempotencyKey(input.context.ownerUserId, input.idempotencyKey);
        if (!existing) return null;
        if (existing.fingerprint !== fingerprint) {
            throw new IdempotencyConflictError("the idempotency key was used with a different request");
        }
        return existing;
    }

    private async create(input: CreatePersonalDebtInput, fingerprint: string | null): Promise<PersonalDebt> {
        const { context, source } = input;
        const creditor = context.ownerUserId;
        const contact = await requireOwnedContact(this.contacts, input.contactId, creditor);
        if (contact.isArchived) throw new BusinessConflictError("contact is archived");
        // La repetición idempotente ya se resolvió: una fecha que hoy es pasada no puede hacerla fallar.
        const dueDate =
            input.dueDate === undefined
                ? null
                : await requireUpcomingDueDate(this.zones, creditor, input.dueDate, this.now());

        const common = {
            id: randomUUID(),
            creditorUserId: creditor,
            contactId: contact.id,
            concept: input.concept,
            amountInCents: input.amountInCents,
            idempotencyKey: input.idempotencyKey ?? null,
            fingerprint,
            dueDate,
            now: this.now(),
        };

        let debt: PersonalDebt;
        switch (source.type) {
            case "MOVEMENT":
                debt = await this.fromMovement(input, source.movementId, common);
                break;
            case "NEW_EXPENSE":
                debt = await this.fromNewExpense(input, source, common);
                break;
            case "INSTALLMENT_PURCHASE":
                debt = await this.fromPurchase(input, source.installmentPurchaseId, common);
                break;
            case "CASH_LOAN":
                debt = await this.fromCashLoan(input, source, common, contact.name);
                break;
        }

        await this.debts.save(debt);
        await this.domainEvents.record({
            type: DomainEventType.PERSONAL_DEBT_CREATED,
            aggregateId: debt.id,
            groupId: null,
            context,
            payload: { source: debt.origin },
            after: personalDebtSnapshot(debt),
        });
        return debt;
    }

    private async fromMovement(
        input: CreatePersonalDebtInput,
        movementId: string,
        common: CommonFields,
    ): Promise<PersonalDebt> {
        const creditor = input.context.ownerUserId;
        const seen = await this.movements.findById(movementId);
        if (!seen) throw new NotFoundError("movement not found");
        await requireOwnedAccount(this.accounts, seen.accountId, creditor);
        if (seen.type !== MovementType.EXPENSE || seen.installmentPurchaseId !== null || seen.isCashLoan) {
            throw new UnprocessableEntityError("the movement cannot be linked to a debt");
        }
        await assertHasCollectionAccount(this.accounts, creditor);

        await lockAccounts(this.accounts, [seen.accountId]);
        await this.debts.lockCreditor(creditor);
        const movement = await this.movements.findById(movementId);
        if (movement?.accountId !== seen.accountId) throw new NotFoundError("movement not found");
        await assertOpenCapacity(this.debts, creditor, this.limits);
        const linked = await this.debts.sumOpenByMovement(movement.id);
        if (linked + input.amountInCents > movement.amount.amountInCents) {
            throw new BusinessConflictError("the debt exceeds the amount of the movement");
        }
        return PersonalDebt.create({
            ...common,
            origin: PersonalDebtOrigin.MOVEMENT,
            movementId: movement.id,
            creditorAccountId: movement.accountId,
            date: movement.date,
        });
    }

    private async fromNewExpense(
        input: CreatePersonalDebtInput,
        source: Extract<CreatePersonalDebtSource, { type: "NEW_EXPENSE" }>,
        common: CommonFields,
    ): Promise<PersonalDebt> {
        const creditor = input.context.ownerUserId;
        await requireOwnedAccount(this.accounts, source.accountId, creditor);
        if (input.amountInCents > source.spentInCents) {
            throw new UnprocessableEntityError("the debt cannot exceed the amount spent");
        }
        await assertHasCollectionAccount(this.accounts, creditor);

        await lockAccounts(this.accounts, [source.accountId]);
        await this.debts.lockCreditor(creditor);
        await assertOpenCapacity(this.debts, creditor, this.limits);
        const movement = await this.registerMovement.execute({
            accountId: source.accountId,
            type: MovementType.EXPENSE,
            amountInCents: source.spentInCents,
            category: source.category,
            description: source.description,
            date: source.date,
            context: input.context,
        });
        return PersonalDebt.create({
            ...common,
            origin: PersonalDebtOrigin.MOVEMENT,
            movementId: movement.id,
            creditorAccountId: movement.accountId,
            date: movement.date,
        });
    }

    private async fromPurchase(
        input: CreatePersonalDebtInput,
        purchaseId: string,
        common: CommonFields,
    ): Promise<PersonalDebt> {
        const creditor = input.context.ownerUserId;
        const seen = await this.purchases.findById(purchaseId);
        if (!seen) throw new NotFoundError("installment purchase not found");
        await requireOwnedAccount(this.accounts, seen.accountId, creditor);
        await assertHasCollectionAccount(this.accounts, creditor);

        // Orden fijo: compra, cuentas y por último el acreedor y sus deudas.
        const purchase = await this.purchases.findByIdForUpdate(seen.id);
        if (!purchase) throw new NotFoundError("installment purchase not found");
        await lockAccounts(this.accounts, [purchase.accountId]);
        await this.debts.lockCreditor(creditor);
        if (!purchase.isActive || purchase.remainingInstallments === 0) {
            throw new BusinessConflictError("the installment purchase is not active");
        }
        await assertOpenCapacity(this.debts, creditor, this.limits);
        if (await this.debts.findOpenByPurchaseAndContact(purchase.id, common.contactId)) {
            throw new BusinessConflictError("the contact already has a debt on this purchase");
        }
        const linked = await this.debts.sumOpenByPurchase(purchase.id);
        if (linked + input.amountInCents > purchase.totalAmount.amountInCents) {
            throw new BusinessConflictError("the debts exceed the amount of the purchase");
        }
        return PersonalDebt.create({
            ...common,
            origin: PersonalDebtOrigin.INSTALLMENT_PURCHASE,
            purchaseId: purchase.id,
            creditorAccountId: purchase.accountId,
            date: purchase.startDate,
            installmentCount: purchase.totalInstallments,
            chargedInstallments: purchase.paidInstallments,
            advancedInstallments: purchase.advancedInstallments,
        });
    }

    private async fromCashLoan(
        input: CreatePersonalDebtInput,
        source: Extract<CreatePersonalDebtSource, { type: "CASH_LOAN" }>,
        common: CommonFields,
        contactName: string,
    ): Promise<PersonalDebt> {
        const creditor = input.context.ownerUserId;
        const account = await requireOwnedAccount(this.accounts, source.accountId, creditor);
        if (account.type === AccountType.CREDIT || !isCollectionAccount(account)) {
            throw new CashLoanAccountTypeError("a cash loan must come from a cash or debit account");
        }

        await lockAccounts(this.accounts, [account.id]);
        await this.debts.lockCreditor(creditor);
        await assertOpenCapacity(this.debts, creditor, this.limits);
        const movement = await this.registerMovement.execute({
            accountId: account.id,
            type: MovementType.EXPENSE,
            amountInCents: input.amountInCents,
            description: describeDebtMovement("Préstamo", input.concept.trim(), contactName),
            date: source.date,
            context: input.context,
            isCashLoan: true,
        });
        return PersonalDebt.create({
            ...common,
            origin: PersonalDebtOrigin.CASH_LOAN,
            movementId: movement.id,
            creditorAccountId: account.id,
            date: movement.date,
        });
    }
}

interface CommonFields {
    id: string;
    creditorUserId: string;
    contactId: string;
    concept: string;
    amountInCents: number;
    idempotencyKey: string | null;
    fingerprint: string | null;
    dueDate: CivilDate | null;
    now: Date;
}
