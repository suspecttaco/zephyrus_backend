import { randomUUID } from "node:crypto";
import { DomainEventType } from "../../../domain/domain-event-types.js";
import { DebtCollection } from "../../../domain/entities/debt-collection.js";
import type { PersonalDebt } from "../../../domain/entities/personal-debt.js";
import {
    BusinessConflictError,
    IdempotencyConflictError,
    NotFoundError,
    UniqueConstraintViolationError,
} from "../../../domain/errors.js";
import type { IAccountRepository } from "../../../domain/repositories/account-repository.js";
import type { IContactRepository } from "../../../domain/repositories/contact-repository.js";
import type { IMovementRepository } from "../../../domain/repositories/movement-repository.js";
import type { IDebtCollectionRepository } from "../../../domain/repositories/debt-collection-repository.js";
import type { IPersonalDebtRepository } from "../../../domain/repositories/personal-debt-repository.js";
import { noopDomainEventRecorder } from "../../domain-event-recorder.js";
import type { DomainEventRecorder } from "../../domain-event-recorder.js";
import { personalDebtSnapshot } from "../../event-snapshots.js";
import { lockAccounts } from "../../guards/lock-accounts.js";
import { requireOwnedDebt } from "../../personal-debt-access.js";
import type { RequestContext } from "../../request-context.js";
import { directUnitOfWork } from "../../unit-of-work.js";
import type { UnitOfWork } from "../../unit-of-work.js";
import { fingerprintOf, resolveCollectionAccount } from "./debt-rules.js";
import type { RecordCollectionIncome } from "./record-collection-income.js";
import { DEFAULT_RESOURCE_LIMITS, assertWithinLimit } from "../../resource-limits.js";
import type { ResourceLimits } from "../../resource-limits.js";

export interface RegisterDebtCollectionInput {
    context: RequestContext;
    debtId: string;
    amountInCents: number;
    accountId?: string;
    note?: string;
    idempotencyKey?: string;
    // Solo para el cobro agrupado: la repetición se resuelve sobre el lote completo, no por deuda.
    batch?: { key: string; fingerprint: string };
}

export interface RegisterDebtCollectionResult {
    collection: DebtCollection;
    debt: PersonalDebt;
    movementId: string | null;
    replayed: boolean;
}

export class RegisterDebtCollection {
    constructor(
        private readonly debts: IPersonalDebtRepository,
        private readonly collections: IDebtCollectionRepository,
        private readonly contacts: IContactRepository,
        private readonly accounts: IAccountRepository,
        private readonly movements: IMovementRepository,
        private readonly income: RecordCollectionIncome,
        private readonly unitOfWork: UnitOfWork = directUnitOfWork,
        private readonly domainEvents: DomainEventRecorder = noopDomainEventRecorder,
        private readonly now: () => Date = () => new Date(),
        private readonly limits: ResourceLimits = DEFAULT_RESOURCE_LIMITS,
    ) {}

    async execute(input: RegisterDebtCollectionInput): Promise<RegisterDebtCollectionResult> {
        const fingerprint =
            input.idempotencyKey === undefined
                ? null
                : fingerprintOf({
                      debtId: input.debtId.toLowerCase(),
                      amountInCents: input.amountInCents,
                      accountId: input.accountId ?? null,
                      note: input.note?.trim() ?? null,
                  });
        try {
            return await this.unitOfWork.run(() => this.register(input, fingerprint));
        } catch (error) {
            if (error instanceof UniqueConstraintViolationError && input.idempotencyKey !== undefined) {
                const winner = await this.collections.findByIdempotencyKey(input.debtId, input.idempotencyKey);
                if (winner) return this.replay(winner, fingerprint);
            }
            throw error;
        }
    }

    private async replay(existing: DebtCollection, fingerprint: string | null): Promise<RegisterDebtCollectionResult> {
        if (existing.fingerprint !== fingerprint) {
            throw new IdempotencyConflictError("the idempotency key was used with a different request");
        }
        const debt = await this.debts.findById(existing.debtId);
        if (!debt) throw new NotFoundError("debt not found");
        const movementId = (await this.movements.findIdsByCollectionIds([existing.id])).get(existing.id) ?? null;
        return { collection: existing, debt, movementId, replayed: true };
    }

    private async register(
        input: RegisterDebtCollectionInput,
        fingerprint: string | null,
    ): Promise<RegisterDebtCollectionResult> {
        const { context } = input;
        const seen = await requireOwnedDebt(this.debts, input.debtId, context.ownerUserId);
        if (input.idempotencyKey !== undefined) {
            const existing = await this.collections.findByIdempotencyKey(seen.id, input.idempotencyKey);
            if (existing) return this.replay(existing, fingerprint);
        }

        const destination = await this.lockDestination(context.ownerUserId, seen, input.accountId);
        const debt = await this.debts.findByIdForUpdate(seen.id);
        if (!debt) throw new NotFoundError("debt not found");
        if (!debt.isActive) throw new BusinessConflictError("the debt does not accept collections");
        assertWithinLimit("personal_debt_collections", await this.collections.countByDebt(debt.id), this.limits);

        const at = this.now();
        const updated = debt.applyCollection(input.amountInCents, at);
        const collection = DebtCollection.create({
            id: randomUUID(),
            debtId: debt.id,
            amountInCents: input.amountInCents,
            accountId: destination,
            note: input.note,
            idempotencyKey: input.batch?.key ?? input.idempotencyKey,
            fingerprint: input.batch?.fingerprint ?? fingerprint,
            now: at,
        });
        const contact = await this.contacts.findById(debt.contactId);
        // El cobro se guarda antes que el movimiento: la clave foránea del INCOME apunta a él.
        await this.collections.save(collection);
        const movement = await this.income.execute({
            context,
            debt,
            collection,
            contactName: contact?.name ?? "",
            date: at,
        });
        await this.debts.save(updated);
        await this.domainEvents.record({
            type: DomainEventType.PERSONAL_DEBT_COLLECTED,
            aggregateId: debt.id,
            groupId: null,
            context,
            payload: { collectionId: collection.id, amountInCents: collection.amountInCents },
            before: personalDebtSnapshot(debt),
            after: personalDebtSnapshot(updated),
        });
        if (!updated.isActive) {
            await this.domainEvents.record({
                type: DomainEventType.PERSONAL_DEBT_SETTLED,
                aggregateId: debt.id,
                groupId: null,
                context,
                after: personalDebtSnapshot(updated),
            });
        }
        return { collection, debt: updated, movementId: movement.id, replayed: false };
    }

    // Si la cuenta se borra entre la lectura y el bloqueo se resuelve una vez más: sin otra DEBIT/CASH, sale el 422.
    private async lockDestination(creditor: string, debt: PersonalDebt, accountId?: string): Promise<string> {
        for (let attempt = 0; ; attempt += 1) {
            const account = await resolveCollectionAccount(this.accounts, creditor, debt, accountId);
            try {
                await lockAccounts(this.accounts, [account.id]);
                return account.id;
            } catch (error) {
                if (!(error instanceof NotFoundError) || attempt >= 1) throw error;
            }
        }
    }
}
