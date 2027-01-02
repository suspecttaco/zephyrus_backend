import { allocateCollection, inCollectionOrder } from "../../../domain/debt-allocation.js";
import type { PersonalDebt } from "../../../domain/entities/personal-debt.js";
import { BulkCollectionConflictError, IdempotencyConflictError, NotFoundError } from "../../../domain/errors.js";
import type { IAccountRepository } from "../../../domain/repositories/account-repository.js";
import type { IContactRepository } from "../../../domain/repositories/contact-repository.js";
import type { IDebtCollectionRepository } from "../../../domain/repositories/debt-collection-repository.js";
import type { IMovementRepository } from "../../../domain/repositories/movement-repository.js";
import type { IPersonalDebtRepository } from "../../../domain/repositories/personal-debt-repository.js";
import { todayIn } from "../../business-date.js";
import { lockAccounts } from "../../guards/lock-accounts.js";
import { requireOwnedAccount } from "../../require-owned-account.js";
import type { RequestContext } from "../../request-context.js";
import { fixedTimeZoneResolver } from "../../time-zone-resolver.js";
import type { TimeZoneResolver } from "../../time-zone-resolver.js";
import { directUnitOfWork } from "../../unit-of-work.js";
import type { UnitOfWork } from "../../unit-of-work.js";
import { candidateOf, requireOwnedContact, snapshotOf } from "./contact-receivable.js";
import { MAX_DEBTS_PER_BULK_COLLECTION, fingerprintOf, requireCollectionAccount } from "./debt-rules.js";
import type { DebtCollectionView } from "./queries.js";
import type { RegisterDebtCollection } from "./register-debt-collection.js";

// El ":" no es válido en claves de cliente: las de lote nunca chocan con las del cobro individual.
const BULK_KEY_PREFIX = "bulk:";

export interface CollectContactDebtsInput {
    context: RequestContext;
    contactId: string;
    accountId: string;
    amountInCents: number;
    snapshot: string;
    creditorAccountId?: string;
    note?: string;
    idempotencyKey?: string;
}

export interface CollectContactDebtsResult {
    accountId: string;
    amountInCents: number;
    collections: DebtCollectionView[];
    debts: PersonalDebt[];
    replayed: boolean;
}

interface Batch {
    key: string;
    fingerprint: string;
}

const byDebtId = (a: { debtId: string }, b: { debtId: string }): number => (a.debtId < b.debtId ? -1 : 1);

export class CollectContactDebts {
    constructor(
        private readonly debts: IPersonalDebtRepository,
        private readonly collections: IDebtCollectionRepository,
        private readonly contacts: IContactRepository,
        private readonly accounts: IAccountRepository,
        private readonly movements: IMovementRepository,
        private readonly registerDebtCollection: RegisterDebtCollection,
        private readonly unitOfWork: UnitOfWork = directUnitOfWork,
        private readonly now: () => Date = () => new Date(),
        private readonly zones: TimeZoneResolver = fixedTimeZoneResolver(),
    ) {}

    async execute(input: CollectContactDebtsInput): Promise<CollectContactDebtsResult> {
        const owner = input.context.ownerUserId;
        const contact = await requireOwnedContact(this.contacts, input.contactId, owner);
        await requireCollectionAccount(this.accounts, owner, input.accountId);
        if (input.creditorAccountId !== undefined) {
            await requireOwnedAccount(this.accounts, input.creditorAccountId, owner);
        }
        return this.unitOfWork.run(async () => {
            await lockAccounts(this.accounts, [input.accountId]);
            await this.debts.lockCreditor(owner);
            const batch = this.batchOf(input, contact.id);
            if (batch) {
                const replay = await this.replay(input, batch);
                if (replay) return replay;
            }
            return this.collect(input, contact.id, batch);
        });
    }

    private batchOf(input: CollectContactDebtsInput, contactId: string): Batch | null {
        if (input.idempotencyKey === undefined) return null;
        return {
            key: `${BULK_KEY_PREFIX}${input.idempotencyKey}`,
            fingerprint: fingerprintOf({
                contactId,
                accountId: input.accountId,
                creditorAccountId: input.creditorAccountId ?? null,
                amountInCents: input.amountInCents,
                snapshot: input.snapshot,
                note: input.note?.trim() ?? null,
            }),
        };
    }

    private async replay(input: CollectContactDebtsInput, batch: Batch): Promise<CollectContactDebtsResult | null> {
        const ownIds = await this.debts.findIdsByCreditor(input.context.ownerUserId);
        const existing = await this.collections.findByDebtsAndKey(ownIds, batch.key);
        if (existing.length === 0) return null;
        if (existing.some((collection) => collection.fingerprint !== batch.fingerprint)) {
            throw new IdempotencyConflictError("the idempotency key was used with a different request");
        }
        const ordered = [...existing].sort(byDebtId);
        const movementIds = await this.movements.findIdsByCollectionIds(ordered.map((item) => item.id));
        const debts: PersonalDebt[] = [];
        for (const collection of ordered) {
            const debt = await this.debts.findById(collection.debtId);
            if (!debt) throw new NotFoundError("debt not found");
            debts.push(debt);
        }
        return {
            accountId: input.accountId,
            amountInCents: ordered.reduce((sum, item) => sum + item.amountInCents, 0),
            collections: ordered.map((collection) => ({
                collection,
                movementId: movementIds.get(collection.id) ?? null,
            })),
            debts,
            replayed: true,
        };
    }

    // Todas las filas se bloquean antes del primer evento: el candado global de eventos no puede cerrar un ciclo.
    private async lockScope(input: CollectContactDebtsInput, contactId: string): Promise<PersonalDebt[]> {
        const ids = (await this.debts.findActiveByCreditor(input.context.ownerUserId))
            .filter((debt) => debt.contactId === contactId)
            .map((debt) => debt.id)
            .sort();
        const locked: PersonalDebt[] = [];
        for (const id of ids) {
            const debt = await this.debts.findByIdForUpdate(id);
            if (debt?.isActive) locked.push(debt);
        }
        return input.creditorAccountId === undefined
            ? locked
            : locked.filter((debt) => debt.creditorAccountId === input.creditorAccountId);
    }

    private async collect(
        input: CollectContactDebtsInput,
        contactId: string,
        batch: Batch | null,
    ): Promise<CollectContactDebtsResult> {
        const scope = await this.lockScope(input, contactId);
        if (snapshotOf(scope) !== input.snapshot) throw new BulkCollectionConflictError("debts_changed");
        if (scope.length === 0) throw new BulkCollectionConflictError("nothing_to_collect");
        const balance = scope.reduce((sum, debt) => sum + debt.remainingInCents, 0);
        if (input.amountInCents > balance) throw new BulkCollectionConflictError("amount_exceeds_balance");

        const today = todayIn(this.now(), await this.zones.forUser(input.context.ownerUserId));
        const allocation = allocateCollection(inCollectionOrder(scope.map(candidateOf), today), input.amountInCents);
        if (allocation.size > MAX_DEBTS_PER_BULK_COLLECTION) {
            throw new BulkCollectionConflictError("too_many_debts", MAX_DEBTS_PER_BULK_COLLECTION);
        }

        const collections: DebtCollectionView[] = [];
        const debts: PersonalDebt[] = [];
        for (const [debtId, amountInCents] of [...allocation].sort(([a], [b]) => (a < b ? -1 : 1))) {
            const result = await this.registerDebtCollection.execute({
                context: input.context,
                debtId,
                amountInCents,
                accountId: input.accountId,
                note: input.note,
                ...(batch && { batch }),
            });
            collections.push({ collection: result.collection, movementId: result.movementId });
            debts.push(result.debt);
        }
        return {
            accountId: input.accountId,
            amountInCents: input.amountInCents,
            collections,
            debts,
            replayed: false,
        };
    }
}
