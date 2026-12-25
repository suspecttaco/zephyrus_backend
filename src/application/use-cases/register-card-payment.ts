import { randomUUID } from "node:crypto";
import type { Account } from "../../domain/entities/account.js";
import { Movement } from "../../domain/entities/movement.js";
import { AccountType, MovementType } from "../../domain/enums.js";
import { BusinessConflictError, NotFoundError } from "../../domain/errors.js";
import { DomainEventType } from "../../domain/domain-event-types.js";
import type { IAccountRepository } from "../../domain/repositories/account-repository.js";
import type { IMovementRepository } from "../../domain/repositories/movement-repository.js";
import { lockAccounts } from "../guards/lock-accounts.js";
import { noopDomainEventRecorder } from "../domain-event-recorder.js";
import type { DomainEventRecorder } from "../domain-event-recorder.js";
import { movementEventPayload, movementSnapshot } from "../event-snapshots.js";
import type { RequestContext } from "../request-context.js";
import { directUnitOfWork } from "../unit-of-work.js";
import type { UnitOfWork } from "../unit-of-work.js";

export interface CardPaymentResult {
    movement: Movement;
    card: Account;
    source: Account;
}

export class RegisterCardPayment {
    constructor(
        private readonly movementRepository: IMovementRepository,
        private readonly accountRepository: IAccountRepository,
        private readonly unitOfWork: UnitOfWork = directUnitOfWork,
        private readonly domainEvents: DomainEventRecorder = noopDomainEventRecorder,
    ) {}

    async execute(input: {
        cardAccountId: string;
        sourceAccountId: string;
        amountInCents: number;
        description?: string;
        date?: Date;
        context: RequestContext;
    }): Promise<CardPaymentResult> {
        return this.unitOfWork.run(async () => {
            const owner = input.context.ownerUserId;
            const seenCard = await this.accountRepository.findById(input.cardAccountId);
            if (seenCard?.userId !== owner) throw new NotFoundError("account not found");
            const seenSource = await this.accountRepository.findById(input.sourceAccountId);
            if (seenSource?.userId !== owner) throw new NotFoundError("source account not found");

            if (seenCard.type !== AccountType.CREDIT) {
                throw new BusinessConflictError("card payments only apply to credit accounts");
            }
            if (seenSource.id === seenCard.id) {
                throw new BusinessConflictError("source and card accounts must be different");
            }
            if (seenSource.type !== AccountType.DEBIT && seenSource.type !== AccountType.CASH) {
                throw new BusinessConflictError("card payments can only be funded from debit or cash accounts");
            }

            // Bloquear antes de insertar el movimiento: el tope a la deuda se evalúa sobre el saldo ya bloqueado.
            const locked = await lockAccounts(this.accountRepository, [seenCard.id, seenSource.id]);
            const card = this.requireLocked(locked, seenCard.id, "account not found");
            const source = this.requireLocked(locked, seenSource.id, "source account not found");

            const movement = Movement.create({
                id: randomUUID(),
                accountId: source.id,
                destinationAccountId: card.id,
                type: MovementType.TRANSFER,
                amountInCents: input.amountInCents,
                description: input.description ?? `Pago de tarjeta: ${card.name}`,
                date: input.date,
            });

            // Primero el origen: sin saldo suficiente no se toca la tarjeta.
            source.transferOut(movement.amount);
            card.payCard(movement.amount);

            await this.movementRepository.save(movement);
            await this.accountRepository.save(source);
            await this.accountRepository.save(card);
            await this.domainEvents.record({
                type: DomainEventType.MOVEMENT_CREATED,
                aggregateId: movement.id,
                groupId: null,
                context: input.context,
                payload: movementEventPayload(movement),
                after: movementSnapshot(movement),
            });

            return { movement, card, source };
        });
    }

    private requireLocked(locked: Map<string, Account>, id: string, message: string): Account {
        const account = locked.get(id);
        if (!account) throw new NotFoundError(message);
        return account;
    }
}
