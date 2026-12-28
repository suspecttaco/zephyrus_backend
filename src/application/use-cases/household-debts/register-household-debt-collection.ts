import { randomUUID } from "node:crypto";
import { DomainEventType } from "../../../domain/domain-event-types.js";
import type { HouseholdDebt } from "../../../domain/entities/household-debt.js";
import { HouseholdDebtCollection } from "../../../domain/entities/household-debt-collection.js";
import {
    BusinessConflictError,
    ForbiddenError,
    IdempotencyConflictError,
    UniqueConstraintViolationError,
} from "../../../domain/errors.js";
import { Permission } from "../../../domain/permissions.js";
import type { IHouseholdDebtCollectionRepository } from "../../../domain/repositories/household-debt-collection-repository.js";
import { Money } from "../../../domain/value-objects/money.js";
import type { CrossBalanceLedger } from "../../cross-balance-ledger.js";
import { noopDomainEventRecorder } from "../../domain-event-recorder.js";
import type { DomainEventRecorder } from "../../domain-event-recorder.js";
import { householdDebtSnapshot } from "../../event-snapshots.js";
import { fingerprintOf } from "../../fingerprint.js";
import type { AuthenticatedContext } from "../../request-context.js";
import { directUnitOfWork } from "../../unit-of-work.js";
import type { UnitOfWork } from "../../unit-of-work.js";
import { authorizeDebt, authorizeDebtLocked } from "./household-debt-access.js";
import type { HouseholdDebtAccessRepositories, HouseholdDebtRole } from "./household-debt-access.js";
import type { HouseholdDebtNotifier } from "./household-debt-notifier.js";
import { DEFAULT_RESOURCE_LIMITS, assertWithinLimit } from "../../resource-limits.js";
import type { ResourceLimits } from "../../resource-limits.js";

export interface RegisterHouseholdDebtCollectionInput {
    context: AuthenticatedContext;
    debtId: string;
    amountInCents: number;
    idempotencyKey?: string;
}

export interface RegisterHouseholdDebtCollectionResult {
    collection: HouseholdDebtCollection;
    debt: HouseholdDebt;
    role: HouseholdDebtRole;
    replayed: boolean;
}

export class RegisterHouseholdDebtCollection {
    constructor(
        private readonly access: HouseholdDebtAccessRepositories,
        private readonly collections: IHouseholdDebtCollectionRepository,
        private readonly ledger: CrossBalanceLedger,
        private readonly notifier: HouseholdDebtNotifier,
        private readonly unitOfWork: UnitOfWork = directUnitOfWork,
        private readonly domainEvents: DomainEventRecorder = noopDomainEventRecorder,
        private readonly now: () => Date = () => new Date(),
        private readonly limits: ResourceLimits = DEFAULT_RESOURCE_LIMITS,
    ) {}

    async execute(input: RegisterHouseholdDebtCollectionInput): Promise<RegisterHouseholdDebtCollectionResult> {
        const fingerprint =
            input.idempotencyKey === undefined
                ? null
                : fingerprintOf({ debtId: input.debtId.toLowerCase(), amountInCents: input.amountInCents });
        try {
            return await this.unitOfWork.run(() => this.register(input, fingerprint));
        } catch (error) {
            if (error instanceof UniqueConstraintViolationError && input.idempotencyKey !== undefined) {
                const { debt, debtRole } = await authorizeDebt(
                    this.access,
                    input.context,
                    input.debtId,
                    Permission.RESOURCE_WRITE_OWN,
                );
                const winner = await this.collections.findByIdempotencyKey(
                    debt.id,
                    input.context.ownerUserId,
                    input.idempotencyKey,
                );
                if (winner) return this.replay(winner, fingerprint, debt, debtRole);
            }
            throw error;
        }
    }

    private replay(
        existing: HouseholdDebtCollection,
        fingerprint: string | null,
        debt: HouseholdDebt,
        role: HouseholdDebtRole,
    ): RegisterHouseholdDebtCollectionResult {
        if (existing.fingerprint !== fingerprint) {
            throw new IdempotencyConflictError("the idempotency key was used with a different request");
        }
        return { collection: existing, debt, role, replayed: true };
    }

    private async register(
        input: RegisterHouseholdDebtCollectionInput,
        fingerprint: string | null,
    ): Promise<RegisterHouseholdDebtCollectionResult> {
        const { context } = input;
        const actor = context.ownerUserId.toLowerCase();
        const { debt, debtRole } = await authorizeDebtLocked(
            this.access,
            this.ledger,
            context,
            input.debtId,
            Permission.RESOURCE_WRITE_OWN,
        );
        // Cobra quien prestó el dinero; el deudor no puede darse por cobrado.
        if (debtRole === "debtor") throw new ForbiddenError("forbidden");

        if (input.idempotencyKey !== undefined) {
            const existing = await this.collections.findByIdempotencyKey(debt.id, actor, input.idempotencyKey);
            if (existing) return this.replay(existing, fingerprint, debt, debtRole);
        }
        if (!debt.isActive) throw new BusinessConflictError("the debt does not accept collections");
        assertWithinLimit("household_debt_collections", await this.collections.countByDebt(debt.id), this.limits);

        const at = this.now();
        const updated = debt.applyCollection(input.amountInCents, at);
        const collection = HouseholdDebtCollection.create({
            id: randomUUID(),
            debtId: debt.id,
            groupId: debt.groupId,
            amountInCents: input.amountInCents,
            remainingAfterInCents: updated.remainingInCents,
            collectedBy: actor,
            idempotencyKey: input.idempotencyKey,
            fingerprint,
            now: at,
        });
        await this.collections.save(collection);
        await this.access.debts.save(updated);
        await this.ledger.reverseDebt(
            debt.groupId,
            debt.debtorUserId,
            debt.creditorUserId,
            Money.fromCents(input.amountInCents),
        );
        await this.notifier.notify({
            debt: updated,
            actorId: actor,
            fact: "collected",
            amountInCents: input.amountInCents,
            at,
            occurrence: collection.id,
        });
        if (!updated.isActive) {
            await this.notifier.notify({
                debt: updated,
                actorId: actor,
                fact: "settled",
                amountInCents: updated.amountInCents,
                at,
            });
        }
        await this.domainEvents.record({
            type: DomainEventType.HOUSEHOLD_DEBT_COLLECTED,
            aggregateId: debt.id,
            groupId: debt.groupId,
            context,
            payload: { collectionId: collection.id, amountInCents: input.amountInCents },
            before: householdDebtSnapshot(debt),
            after: householdDebtSnapshot(updated),
        });
        if (!updated.isActive) {
            await this.domainEvents.record({
                type: DomainEventType.HOUSEHOLD_DEBT_SETTLED,
                aggregateId: debt.id,
                groupId: debt.groupId,
                context,
                after: householdDebtSnapshot(updated),
            });
        }
        return { collection, debt: updated, role: debtRole, replayed: false };
    }
}
