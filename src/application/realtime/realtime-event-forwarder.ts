import { DomainEventType } from "../../domain/domain-event-types.js";
import type { JsonObject, JsonValue, StoredDomainEvent } from "../../domain/entities/domain-event.js";
import { SettlementStatus } from "../../domain/enums.js";
import type { IAccountRepository } from "../../domain/repositories/account-repository.js";
import type { DomainEventHandler } from "../domain-event-bus.js";
import { log } from "../logging/logger.js";
import type { BudgetExceededDetector } from "./budget-exceeded-detector.js";
import type { RealtimeHub } from "./realtime-hub.js";
import type { Audience, RealtimeMessage, RealtimeMessageType } from "./realtime-types.js";

const BALANCE_CAUSES: ReadonlySet<string> = new Set([
    DomainEventType.EXPENSE_CREATED,
    DomainEventType.EXPENSE_UPDATED,
    DomainEventType.EXPENSE_DELETED,
    DomainEventType.PARTICIPATION_CREATED,
    DomainEventType.PARTICIPATION_UPDATED,
    DomainEventType.PARTICIPATION_DELETED,
    DomainEventType.SETTLEMENT_SETTLED,
    DomainEventType.LOAN_REGISTERED,
    DomainEventType.LOAN_PAYMENT_REGISTERED,
    DomainEventType.LOAN_LIQUIDATED,
    // La disputa y su retiro no mueven saldos; la resolución sí cuando anula la deuda. Solo se publica la señal, sin datos de la deuda.
    DomainEventType.HOUSEHOLD_DEBT_CREATED,
    DomainEventType.HOUSEHOLD_DEBT_COLLECTED,
    DomainEventType.HOUSEHOLD_DEBT_CANCELLED,
    DomainEventType.HOUSEHOLD_DEBT_DISPUTE_RESOLVED,
]);

const INSTALLMENT_TYPES: ReadonlyMap<string, RealtimeMessageType> = new Map([
    [DomainEventType.INSTALLMENT_PURCHASE_CREATED, "installment.created"],
    [DomainEventType.INSTALLMENT_PURCHASE_PAID, "installment.paid"],
    [DomainEventType.INSTALLMENT_PURCHASE_ADVANCED, "installment.advanced"],
    [DomainEventType.INSTALLMENT_PURCHASE_CANCELLED, "installment.cancelled"],
    [DomainEventType.INSTALLMENT_PURCHASE_CHARGED, "installment.charged"],
    [DomainEventType.INSTALLMENT_PURCHASE_RESCHEDULED, "installment.rescheduled"],
    [DomainEventType.INSTALLMENT_PURCHASE_UPDATED, "installment.updated"],
]);

// Solo claves conocidas: el payload y los snapshots llevan más de lo que un cliente debe ver.
function pick(source: JsonObject | null, key: string): JsonValue {
    const value = source?.[key];
    return value === undefined ? null : value;
}

// Una liquidación verificada mueve el balance cruzado igual que settlement.settled.
function changesBalance(stored: StoredDomainEvent): boolean {
    const { event } = stored;
    if (BALANCE_CAUSES.has(event.type)) return true;
    return (
        event.type === DomainEventType.SETTLEMENT_STATUS_CHANGED &&
        event.after?.status === SettlementStatus.VERIFIED_SETTLED
    );
}

export class RealtimeEventForwarder implements DomainEventHandler {
    constructor(
        private readonly hub: RealtimeHub,
        private readonly accounts: Pick<IAccountRepository, "findById">,
        private readonly budgetDetector?: BudgetExceededDetector,
    ) {}

    async handle(stored: StoredDomainEvent): Promise<void> {
        const { event } = stored;
        const installment = INSTALLMENT_TYPES.get(event.type);
        if (installment) {
            await this.forwardInstallment(stored, installment);
            return;
        }
        if (event.groupId === null) return;
        const audience: Audience = { kind: "group", groupId: event.groupId };
        const occurredAt = event.occurredAt.toISOString();

        if (event.type === DomainEventType.EXPENSE_CREATED) {
            await this.hub.publish(audience, {
                id: event.id,
                type: "expense.created",
                occurredAt,
                groupId: event.groupId,
                data: {
                    expenseId: event.aggregateId,
                    categoryId: pick(event.after, "categoryId"),
                    amountInCents: pick(event.payload, "amountInCents"),
                    paidBy: pick(event.payload, "paidBy"),
                    participantCount: pick(event.payload, "participantCount"),
                },
            });
        }
        if (changesBalance(stored)) {
            await this.hub.publish(audience, {
                id: event.id,
                type: "balance.changed",
                occurredAt,
                groupId: event.groupId,
                data: { cause: event.type },
            });
        }
        if (
            this.budgetDetector &&
            (event.type === DomainEventType.EXPENSE_CREATED || event.type === DomainEventType.EXPENSE_UPDATED)
        ) {
            await this.forwardBudgetExceeded(stored, audience);
        }
    }

    private async forwardBudgetExceeded(stored: StoredDomainEvent, audience: Audience): Promise<void> {
        const detector = this.budgetDetector;
        if (!detector || !(await this.hub.hasAudience(audience))) return;
        let messages: RealtimeMessage[];
        try {
            messages = await detector.detect(stored);
        } catch {
            log.warn("realtime_warning", { what: "budget_check_failed", type: stored.event.type });
            return;
        }
        for (const message of messages) await this.hub.publish(audience, message);
    }

    private async forwardInstallment(stored: StoredDomainEvent, type: RealtimeMessageType): Promise<void> {
        const { event } = stored;
        const accountId = event.payload.accountId;
        if (typeof accountId !== "string") return;
        const account = await this.accounts.findById(accountId);
        if (!account) return;
        await this.hub.publish(
            { kind: "user", userId: account.userId },
            {
                id: event.id,
                type,
                occurredAt: event.occurredAt.toISOString(),
                groupId: null,
                data: {
                    purchaseId: event.aggregateId,
                    accountId,
                    paidInstallments: pick(event.after, "paidInstallments"),
                    totalInstallments: pick(event.after, "totalInstallments"),
                },
            },
        );
    }
}
