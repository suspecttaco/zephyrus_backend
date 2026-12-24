import { parseCivilIso } from "../civil-date.js";
import { NotificationType } from "../enums.js";
import type { HouseholdDebtNotificationType } from "../enums.js";
import { DomainValidationError } from "../errors.js";
import { requiredText, validDate } from "../text.js";

export const MAX_NOTIFICATION_MESSAGE_LENGTH = 500;

export interface NotificationProps {
    id: string;
    userId: string;
    type: NotificationType;
    settlementId: string | null;
    groupId: string | null;
    historyEntryId: string | null;
    actorUserId: string | null;
    accountId: string | null;
    cutOffDate: string | null;
    householdDebtId: string | null;
    originKey: string | null;
    amountInCents: number;
    message: string;
    readAt: Date | null;
    createdAt: Date;
}

export type NewNotification = Pick<NotificationProps, "id" | "userId" | "type" | "amountInCents" | "message"> & {
    settlementId: string;
    groupId: string;
    historyEntryId: string;
    actorUserId: string;
    createdAt?: Date;
};

export interface NewHouseholdDebtNotification {
    id: string;
    userId: string;
    type: HouseholdDebtNotificationType;
    householdDebtId: string;
    groupId: string;
    actorUserId: string;
    // Identifica el hecho (p. ej. el cobro): con el usuario hace inofensiva cualquier repetición.
    originKey: string;
    amountInCents: number;
    message: string;
    createdAt?: Date;
}

export interface NewCardCutOffReminder {
    id: string;
    userId: string;
    accountId: string;
    cutOffDate: string;
    amountInCents: number;
    message: string;
    createdAt?: Date;
}

export class Notification {
    readonly id: string;
    readonly userId: string;
    readonly type: NotificationType;
    readonly settlementId: string | null;
    readonly groupId: string | null;
    readonly historyEntryId: string | null;
    readonly actorUserId: string | null;
    readonly accountId: string | null;
    readonly cutOffDate: string | null;
    readonly householdDebtId: string | null;
    readonly originKey: string | null;
    readonly amountInCents: number;
    readonly message: string;
    readonly readAt: Date | null;
    readonly createdAt: Date;

    private constructor(props: NotificationProps) {
        this.id = props.id;
        this.userId = props.userId;
        this.type = props.type;
        this.settlementId = props.settlementId;
        this.groupId = props.groupId;
        this.historyEntryId = props.historyEntryId;
        this.actorUserId = props.actorUserId;
        this.accountId = props.accountId;
        this.cutOffDate = props.cutOffDate;
        this.householdDebtId = props.householdDebtId;
        this.originKey = props.originKey;
        this.amountInCents = props.amountInCents;
        this.message = props.message;
        this.readAt = props.readAt;
        this.createdAt = props.createdAt;
    }

    isRead(): boolean {
        return this.readAt !== null;
    }

    toProps(): NotificationProps {
        return {
            id: this.id,
            userId: this.userId,
            type: this.type,
            settlementId: this.settlementId,
            groupId: this.groupId,
            historyEntryId: this.historyEntryId,
            actorUserId: this.actorUserId,
            accountId: this.accountId,
            cutOffDate: this.cutOffDate,
            householdDebtId: this.householdDebtId,
            originKey: this.originKey,
            amountInCents: this.amountInCents,
            message: this.message,
            readAt: this.readAt,
            createdAt: this.createdAt,
        };
    }

    // Conserva el primer instante de lectura: marcar de nuevo no lo mueve.
    markRead(at: Date): Notification {
        if (this.readAt !== null) return this;
        return Notification.restore({ ...this.toProps(), readAt: at });
    }

    withMessage(message: string): Notification {
        return Notification.restore({ ...this.toProps(), message });
    }

    static restore(props: NotificationProps): Notification {
        if (!Object.values(NotificationType).includes(props.type)) {
            throw new DomainValidationError(`invalid notification type ${props.type}`);
        }
        const message = requiredText(props.message, "message");
        if (message.length > MAX_NOTIFICATION_MESSAGE_LENGTH) {
            throw new DomainValidationError(
                `message must have at most ${String(MAX_NOTIFICATION_MESSAGE_LENGTH)} characters`,
            );
        }
        if (!Number.isSafeInteger(props.amountInCents) || props.amountInCents <= 0) {
            throw new DomainValidationError("amount must be a positive integer number of cents");
        }
        const createdAt = validDate(props.createdAt, "createdAt");
        const readAt = props.readAt === null ? null : validDate(props.readAt, "readAt");
        if (readAt !== null && readAt.getTime() < createdAt.getTime()) {
            throw new DomainValidationError("a notification cannot be read before it was created");
        }
        const origin = Notification.validatedOrigin(props);
        return new Notification({
            id: requiredText(props.id, "notification id"),
            userId: requiredText(props.userId, "user id"),
            type: props.type,
            ...origin,
            amountInCents: props.amountInCents,
            message,
            readAt,
            createdAt,
        });
    }

    static create(props: NewNotification): Notification {
        return Notification.restore({
            ...props,
            accountId: null,
            cutOffDate: null,
            householdDebtId: null,
            originKey: null,
            readAt: null,
            createdAt: props.createdAt ?? new Date(),
        });
    }

    static createCardCutOffReminder(props: NewCardCutOffReminder): Notification {
        return Notification.restore({
            ...props,
            type: NotificationType.CARD_CUTOFF_REMINDER,
            settlementId: null,
            groupId: null,
            historyEntryId: null,
            actorUserId: null,
            householdDebtId: null,
            originKey: null,
            readAt: null,
            createdAt: props.createdAt ?? new Date(),
        });
    }

    static createForHouseholdDebt(props: NewHouseholdDebtNotification): Notification {
        return Notification.restore({
            ...props,
            settlementId: null,
            historyEntryId: null,
            accountId: null,
            cutOffDate: null,
            readAt: null,
            createdAt: props.createdAt ?? new Date(),
        });
    }

    // Una fila es de liquidación o de corte, nunca una mezcla: la misma regla la impone el CHECK de la tabla.
    private static validatedOrigin(
        props: NotificationProps,
    ): Pick<
        NotificationProps,
        | "settlementId"
        | "groupId"
        | "historyEntryId"
        | "actorUserId"
        | "accountId"
        | "cutOffDate"
        | "householdDebtId"
        | "originKey"
    > {
        const settlementFields = [props.settlementId, props.groupId, props.historyEntryId, props.actorUserId];
        const debtFields = [props.householdDebtId, props.originKey];
        if (props.type.startsWith("HOUSEHOLD_DEBT_")) {
            if (props.settlementId !== null || props.historyEntryId !== null) {
                throw new DomainValidationError("a household debt notification cannot reference a settlement");
            }
            if (props.accountId !== null || props.cutOffDate !== null) {
                throw new DomainValidationError("a household debt notification cannot reference an account cut-off");
            }
            const [householdDebtId, originKey] = debtFields;
            return {
                settlementId: null,
                groupId: requiredText(props.groupId ?? "", "group id"),
                historyEntryId: null,
                actorUserId: requiredText(props.actorUserId ?? "", "actor"),
                accountId: null,
                cutOffDate: null,
                householdDebtId: requiredText(householdDebtId ?? "", "household debt id"),
                originKey: requiredText(originKey ?? "", "origin key"),
            };
        }
        if (debtFields.some((field) => field !== null)) {
            throw new DomainValidationError("only a household debt notification can reference a household debt");
        }
        if (props.type === NotificationType.CARD_CUTOFF_REMINDER) {
            if (settlementFields.some((field) => field !== null)) {
                throw new DomainValidationError("a card cut-off reminder cannot reference a settlement");
            }
            if (props.accountId === null || props.cutOffDate === null) {
                throw new DomainValidationError("a card cut-off reminder requires an account and a cut-off date");
            }
            if (parseCivilIso(props.cutOffDate) === null) {
                throw new DomainValidationError("cutOffDate must be a valid YYYY-MM-DD date");
            }
            return {
                settlementId: null,
                groupId: null,
                historyEntryId: null,
                actorUserId: null,
                accountId: requiredText(props.accountId, "account id"),
                cutOffDate: props.cutOffDate,
                householdDebtId: null,
                originKey: null,
            };
        }
        if (props.accountId !== null || props.cutOffDate !== null) {
            throw new DomainValidationError("a settlement notification cannot reference an account cut-off");
        }
        const [settlementId, groupId, historyEntryId, actorUserId] = settlementFields;
        return {
            settlementId: requiredText(settlementId ?? "", "settlement id"),
            groupId: requiredText(groupId ?? "", "group id"),
            historyEntryId: requiredText(historyEntryId ?? "", "history entry id"),
            actorUserId: requiredText(actorUserId ?? "", "actor"),
            accountId: null,
            cutOffDate: null,
            householdDebtId: null,
            originKey: null,
        };
    }
}
