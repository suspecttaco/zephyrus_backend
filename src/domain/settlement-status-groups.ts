import { SettlementStatus } from "./enums.js";

export const PENDING_SETTLEMENT_STATUSES: readonly SettlementStatus[] = [
    SettlementStatus.CALCULATED_PENDING,
    SettlementStatus.NOTIFIED,
    SettlementStatus.PAID_UNDER_REVIEW,
];

export const CLOSED_SETTLEMENT_STATUSES: readonly SettlementStatus[] = [
    SettlementStatus.VERIFIED_SETTLED,
    SettlementStatus.CANCELLED,
];
