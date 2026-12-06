import { MAX_NOTIFICATION_MESSAGE_LENGTH } from "./entities/notification.js";
import { NotificationType } from "./enums.js";
import type { HouseholdDebtNotificationType, SettlementNotificationType } from "./enums.js";

export function formatAmount(amountInCents: number): string {
    const cents = amountInCents % 100;
    return `$${String((amountInCents - cents) / 100)}.${String(cents).padStart(2, "0")}`;
}

const TEMPLATES: Readonly<Record<SettlementNotificationType, (amount: string) => string>> = {
    [NotificationType.SETTLEMENT_CREATED]: (amount) => `Se creó una liquidación por ${amount}.`,
    [NotificationType.SETTLEMENT_NOTIFIED]: (amount) => `Tienes una liquidación por ${amount} pendiente de pago.`,
    [NotificationType.SETTLEMENT_PAYMENT_DECLARED]: (amount) =>
        `Se declaró el pago de una liquidación por ${amount}; queda en revisión.`,
    [NotificationType.SETTLEMENT_PAYMENT_REJECTED]: (amount) =>
        `Se rechazó el pago declarado de una liquidación por ${amount}.`,
    [NotificationType.SETTLEMENT_VERIFIED]: (amount) => `Se verificó y liquidó una liquidación por ${amount}.`,
    [NotificationType.SETTLEMENT_CANCELLED]: (amount) => `Se anuló una liquidación por ${amount}.`,
};

export function notificationMessage(type: SettlementNotificationType, amountInCents: number): string {
    return TEMPLATES[type](formatAmount(amountInCents));
}

const DEBT_TEMPLATES: Readonly<Record<HouseholdDebtNotificationType, (name: string, amount: string) => string>> = {
    [NotificationType.HOUSEHOLD_DEBT_CREATED]: (name, amount) => `${name} registró una deuda del hogar por ${amount}.`,
    [NotificationType.HOUSEHOLD_DEBT_COLLECTED]: (name, amount) =>
        `${name} registró un cobro de ${amount} de una deuda del hogar.`,
    [NotificationType.HOUSEHOLD_DEBT_DISPUTED]: (name, amount) => `${name} disputó una deuda del hogar por ${amount}.`,
    [NotificationType.HOUSEHOLD_DEBT_DISPUTE_WITHDRAWN]: (name, amount) =>
        `${name} retiró la disputa de una deuda del hogar por ${amount}.`,
    [NotificationType.HOUSEHOLD_DEBT_DISPUTE_RESOLVED]: (name, amount) =>
        `${name} resolvió la disputa de una deuda del hogar por ${amount}.`,
    [NotificationType.HOUSEHOLD_DEBT_CANCELLED]: (name, amount) => `${name} anuló una deuda del hogar por ${amount}.`,
    [NotificationType.HOUSEHOLD_DEBT_SETTLED]: (name, amount) =>
        `Se saldó una deuda del hogar por ${amount} con ${name}.`,
};

// El nombre es el de la contraparte; nunca concepto, notas ni motivo de disputa.
export function householdDebtMessage(
    type: HouseholdDebtNotificationType,
    counterpartName: string,
    amountInCents: number,
): string {
    const build = (name: string): string => DEBT_TEMPLATES[type](name, formatAmount(amountInCents));
    const full = build(counterpartName);
    if (full.length <= MAX_NOTIFICATION_MESSAGE_LENGTH) return full;
    const keep = Math.max(1, counterpartName.length - (full.length - MAX_NOTIFICATION_MESSAGE_LENGTH) - 1);
    return build(`${counterpartName.slice(0, keep)}…`);
}

export interface CardCutOffMessageInput {
    accountName: string;
    cutOffDate: string;
    daysUntilCutOff: number;
    balanceInCents: number;
    installmentsInCents?: number;
    paymentDueDays?: number | null;
    paymentDueDate?: string | null;
}

function groupedAmount(amountInCents: number): string {
    const cents = amountInCents % 100;
    const digits = String((amountInCents - cents) / 100);
    let whole = "";
    for (let index = 0; index < digits.length; index += 1) {
        if (index > 0 && (digits.length - index) % 3 === 0) whole += ",";
        whole += digits[index];
    }
    return `$${whole}.${String(cents).padStart(2, "0")}`;
}

function displayDate(isoDate: string): string {
    const [year, month, day] = isoDate.split("-");
    return `${day}/${month}/${year}`;
}

function remainingDays(days: number): string {
    if (days === 0) return "hoy";
    return days === 1 ? "en 1 día" : `en ${String(days)} días`;
}

function paymentTerm(input: CardCutOffMessageInput): string {
    const { paymentDueDays, paymentDueDate } = input;
    if (paymentDueDays == null || paymentDueDate == null) return "";
    const unit = paymentDueDays === 1 ? "día" : "días";
    return ` Después del corte tendrás ${String(paymentDueDays)} ${unit} para pagar, hasta el ${displayDate(paymentDueDate)}.`;
}

export function cardCutOffMessage(input: CardCutOffMessageInput): string {
    const term = paymentTerm(input);
    const installments = input.installmentsInCents ?? 0;
    const pending = installments > 0 ? ` Mensualidades por cargar en este corte: ${groupedAmount(installments)}.` : "";
    const used = groupedAmount(Math.max(input.balanceInCents, 0));
    const build = (name: string): string =>
        `Tu tarjeta ${name} corta el ${displayDate(input.cutOffDate)} (${remainingDays(input.daysUntilCutOff)}).${term} Saldo usado: ${used}.${pending} Paga a tiempo para evitar intereses.`;
    const full = build(input.accountName);
    if (full.length <= MAX_NOTIFICATION_MESSAGE_LENGTH) return full;
    const keep = Math.max(1, input.accountName.length - (full.length - MAX_NOTIFICATION_MESSAGE_LENGTH) - 1);
    return build(`${input.accountName.slice(0, keep)}…`);
}
