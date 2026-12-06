import { NotificationType, SettlementStatus, type SettlementNotificationType } from "./enums.js";
import { DomainValidationError } from "./errors.js";

const { CALCULATED_PENDING, NOTIFIED, PAID_UNDER_REVIEW, VERIFIED_SETTLED, CANCELLED } = SettlementStatus;

const key = (from: SettlementStatus | null, to: SettlementStatus): string => `${from ?? "null"}>${to}`;

// Etiqueta los pares que la máquina de estados (o la creación) ya produce; no decide cuáles son válidos.
const TYPES: Readonly<Record<string, SettlementNotificationType>> = {
    [key(null, CALCULATED_PENDING)]: NotificationType.SETTLEMENT_CREATED,
    [key(null, VERIFIED_SETTLED)]: NotificationType.SETTLEMENT_VERIFIED,
    [key(CALCULATED_PENDING, NOTIFIED)]: NotificationType.SETTLEMENT_NOTIFIED,
    [key(NOTIFIED, PAID_UNDER_REVIEW)]: NotificationType.SETTLEMENT_PAYMENT_DECLARED,
    [key(PAID_UNDER_REVIEW, CALCULATED_PENDING)]: NotificationType.SETTLEMENT_PAYMENT_REJECTED,
    [key(PAID_UNDER_REVIEW, VERIFIED_SETTLED)]: NotificationType.SETTLEMENT_VERIFIED,
    [key(CALCULATED_PENDING, CANCELLED)]: NotificationType.SETTLEMENT_CANCELLED,
    [key(NOTIFIED, CANCELLED)]: NotificationType.SETTLEMENT_CANCELLED,
    [key(PAID_UNDER_REVIEW, CANCELLED)]: NotificationType.SETTLEMENT_CANCELLED,
};

export function notificationTypeFor(from: SettlementStatus | null, to: SettlementStatus): SettlementNotificationType {
    const entryKey = key(from, to);
    if (!Object.hasOwn(TYPES, entryKey)) {
        throw new DomainValidationError("the status change has no notification type");
    }
    return TYPES[entryKey];
}
