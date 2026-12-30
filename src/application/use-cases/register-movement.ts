import { OTHER_PERSONAL_CATEGORY } from "../../domain/category-list.js";
import { randomUUID } from "node:crypto";
import type { CivilDate } from "../../domain/civil-date.js";
import type { Account } from "../../domain/entities/account.js";
import { Movement } from "../../domain/entities/movement.js";
import { InvalidTransferError, NotFoundError } from "../../domain/errors.js";
import { MovementType } from "../../domain/enums.js";
import type { IMovementRepository } from "../../domain/repositories/movement-repository.js";
import type { IAccountRepository } from "../../domain/repositories/account-repository.js";
import { DomainEventType } from "../../domain/domain-event-types.js";
import { DEFAULT_TIME_ZONE } from "../../domain/time-zone-catalog.js";
import { predefinedCategoriesOnly, type CategoryResolver } from "../category-resolver.js";
import { lockAccounts } from "../guards/lock-accounts.js";
import { noopDomainEventRecorder } from "../domain-event-recorder.js";
import type { DomainEventRecorder } from "../domain-event-recorder.js";
import { movementEventPayload, movementSnapshot } from "../event-snapshots.js";
import type { RequestContext } from "../request-context.js";
import { assertPostedDateRange } from "../posting-info.js";
import { fixedTimeZoneResolver } from "../time-zone-resolver.js";
import type { TimeZoneResolver } from "../time-zone-resolver.js";
import { directUnitOfWork } from "../unit-of-work.js";
import type { UnitOfWork } from "../unit-of-work.js";

export class RegisterMovement {
    constructor(
        private readonly movementRepository: IMovementRepository,
        private readonly accountRepository: IAccountRepository,
        private readonly unitOfWork: UnitOfWork = directUnitOfWork,
        private readonly domainEvents: DomainEventRecorder = noopDomainEventRecorder,
        private readonly zones: TimeZoneResolver = fixedTimeZoneResolver(),
        private readonly categories: CategoryResolver = predefinedCategoriesOnly,
    ) {}

    async execute(input: {
        accountId: string;
        type: MovementType;
        amountInCents: number;
        category?: string;
        description: string;
        destinationAccountId?: string; // obligatorio solo si type = TRANSFER
        date?: Date;
        postedDate?: CivilDate | null;
        context?: RequestContext;
        // Solo los casos de uso de deudas personales los usan; el esquema HTTP de movimientos nunca los expone.
        isCashLoan?: boolean;
        debtCollectionId?: string;
        // Solo ConfirmRecurringPayment lo usa: el cuerpo HTTP de movimientos no admite el vínculo.
        recurring?: { paymentId: string; occurrenceDate: CivilDate };
    }): Promise<Movement> {
        const date = input.date ?? new Date();
        if (input.postedDate !== null && input.postedDate !== undefined) {
            const ownerId =
                input.context?.ownerUserId ?? (await this.accountRepository.findById(input.accountId))?.userId;
            const zone = ownerId === undefined ? DEFAULT_TIME_ZONE : await this.zones.forUser(ownerId);
            assertPostedDateRange(date, input.postedDate, zone);
        }
        return this.unitOfWork.run(async () => {
            const seen = await this.accountRepository.findById(input.accountId);
            if (!seen) throw new NotFoundError("account not found");
            if (input.context && seen.userId !== input.context.ownerUserId) {
                throw new NotFoundError("account not found");
            }

            const { recurring, ...fields } = input;
            const movement = Movement.create({
                id: randomUUID(),
                ...fields,
                date,
                recurringPaymentId: recurring?.paymentId ?? null,
                occurrenceDate: recurring?.occurrenceDate ?? null,
            });
            // La de un pago recurrente se validó al asignarla y confirmar no vuelve a exigirla. «Otro» no se quita.
            if (!recurring && movement.category !== null && movement.category !== OTHER_PERSONAL_CATEGORY) {
                await this.categories.assertAssignable({ userId: seen.userId }, movement.category);
            }
            const isTransfer = movement.type === MovementType.TRANSFER && movement.destinationAccountId !== null;

            if (isTransfer) {
                const destination = await this.accountRepository.findById(movement.destinationAccountId);
                if (!destination) throw new NotFoundError("destination account not found");
                if (destination.userId !== seen.userId) {
                    if (input.context) {
                        throw new NotFoundError("destination account not found");
                    }
                    throw new InvalidTransferError(
                        "transfers are only allowed between accounts of the same user",
                        "destinationAccountId",
                    );
                }
            }

            // Bloquear antes de insertar el movimiento: su clave foránea toma un bloqueo débil sobre la cuenta que
            // luego habría que escalar, y de ahí salen los interbloqueos entre ingresos concurrentes.
            const locked = await lockAccounts(this.accountRepository, [seen.id, movement.destinationAccountId]);
            const account = this.requireLocked(locked, seen.id);

            if (!isTransfer) {
                account.applyMovement(movement.type, movement.amount);

                await this.movementRepository.save(movement);
                await this.accountRepository.save(account);
                await this.recordCreated(movement, account.userId, input.context);

                return movement;
            }

            const destination = this.requireLocked(locked, movement.destinationAccountId);

            // Primero el origen: es el único lado que puede fallar (saldo insuficiente o límite excedido)
            account.transferOut(movement.amount);
            destination.transferIn(movement.amount);

            await this.movementRepository.save(movement);
            await this.accountRepository.save(account);
            await this.accountRepository.save(destination);
            await this.recordCreated(movement, account.userId, input.context);

            return movement;
        });
    }

    private requireLocked(locked: Map<string, Account>, id: string): Account {
        const account = locked.get(id);
        if (!account) throw new NotFoundError("account not found");
        return account;
    }

    private async recordCreated(movement: Movement, ownerUserId: string, context?: RequestContext): Promise<void> {
        await this.domainEvents.record({
            type: DomainEventType.MOVEMENT_CREATED,
            aggregateId: movement.id,
            groupId: null,
            context: context ?? { ownerUserId },
            payload: movementEventPayload(movement),
            after: movementSnapshot(movement),
        });
    }
}
