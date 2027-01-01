import { parseCivilIso } from "../civil-date.js";
import { NotificationType } from "../enums.js";
import type { HouseholdDebtNotificationType, ReminderNotificationType } from "../enums.js";
import { DomainValidationError } from "../errors.js";
import { requiredText, validDate } from "../text.js";

export const MAX_NOTIFICATION_MESSAGE_LENGTH = 500;
export const RELEASE_NOTE_NOTIFICATION_MESSAGE = "Hay novedades en la app. Toca para verlas.";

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
    dueDate: string | null;
    recurringPaymentId: string | null;
    personalDebtId: string | null;
    releaseNoteId: string | null;
    // Solo es null en RELEASE_NOTE, que no habla de dinero.
    amountInCents: number | null;
    message: string;
    readAt: Date | null;
    createdAt: Date;
}

export type NewNotification = Pick<NotificationProps, "id" | "userId" | "type" | "message"> & {
    amountInCents: number;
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

export interface NewReleaseNoteNotification {
    id: string;
    userId: string;
    releaseNoteId: string;
    publishedAt: Date;
}

export interface ReminderSource {
    accountId?: string;
    recurringPaymentId?: string;
    personalDebtId?: string;
    householdDebtId?: string;
    groupId?: string;
}

export interface NewPaymentReminder extends ReminderSource {
    id: string;
    userId: string;
    type: ReminderNotificationType;
    dueDate: string;
    amountInCents: number;
    message: string;
    createdAt?: Date;
}

// Un aviso por usuario, tipo, pago y fecha de vencimiento: la clave resume los tres últimos.
export function reminderOriginKey(type: ReminderNotificationType, sourceId: string, dueDate: string): string {
    return `${type}:${sourceId}:${dueDate}`;
}

type SourceField = keyof ReminderSource;

const REMINDER_SOURCES: Readonly<Record<ReminderNotificationType, readonly (readonly SourceField[])[]>> = {
    [NotificationType.CARD_PAYMENT_REMINDER]: [["accountId"]],
    [NotificationType.INSTALLMENT_CHARGE_REMINDER]: [["accountId"]],
    [NotificationType.RECURRING_PAYMENT_REMINDER]: [["accountId", "recurringPaymentId"]],
    [NotificationType.DEBT_PAYMENT_REMINDER]: [["groupId", "householdDebtId"]],
    [NotificationType.DEBT_COLLECTION_REMINDER]: [["personalDebtId"], ["groupId", "householdDebtId"]],
};

const SOURCE_FIELDS: readonly SourceField[] = [
    "accountId",
    "groupId",
    "householdDebtId",
    "personalDebtId",
    "recurringPaymentId",
];

const isReminderType = (type: NotificationType): type is ReminderNotificationType =>
    Object.hasOwn(REMINDER_SOURCES, type);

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
    readonly dueDate: string | null;
    readonly recurringPaymentId: string | null;
    readonly personalDebtId: string | null;
    readonly releaseNoteId: string | null;
    readonly amountInCents: number | null;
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
        this.dueDate = props.dueDate;
        this.recurringPaymentId = props.recurringPaymentId;
        this.personalDebtId = props.personalDebtId;
        this.releaseNoteId = props.releaseNoteId;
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
            dueDate: this.dueDate,
            recurringPaymentId: this.recurringPaymentId,
            personalDebtId: this.personalDebtId,
            releaseNoteId: this.releaseNoteId,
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
        const amount = props.amountInCents;
        if (props.type === NotificationType.RELEASE_NOTE) {
            if (amount !== null) throw new DomainValidationError("a release note notification has no amount");
        } else if (amount === null || !Number.isSafeInteger(amount) || amount <= 0) {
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
            dueDate: null,
            recurringPaymentId: null,
            personalDebtId: null,
            releaseNoteId: null,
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
            dueDate: null,
            recurringPaymentId: null,
            personalDebtId: null,
            releaseNoteId: null,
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
            dueDate: null,
            recurringPaymentId: null,
            personalDebtId: null,
            releaseNoteId: null,
            readAt: null,
            createdAt: props.createdAt ?? new Date(),
        });
    }

    static createPaymentReminder(props: NewPaymentReminder): Notification {
        const sourceId =
            props.recurringPaymentId ?? props.householdDebtId ?? props.personalDebtId ?? props.accountId ?? "";
        return Notification.restore({
            id: props.id,
            userId: props.userId,
            type: props.type,
            settlementId: null,
            groupId: props.groupId ?? null,
            historyEntryId: null,
            actorUserId: null,
            accountId: props.accountId ?? null,
            cutOffDate: null,
            householdDebtId: props.householdDebtId ?? null,
            originKey: reminderOriginKey(props.type, sourceId, props.dueDate),
            dueDate: props.dueDate,
            recurringPaymentId: props.recurringPaymentId ?? null,
            personalDebtId: props.personalDebtId ?? null,
            releaseNoteId: null,
            amountInCents: props.amountInCents,
            message: props.message,
            readAt: null,
            createdAt: props.createdAt ?? new Date(),
        });
    }

    static createForReleaseNote(props: NewReleaseNoteNotification): Notification {
        return Notification.restore({
            id: props.id,
            userId: props.userId,
            type: NotificationType.RELEASE_NOTE,
            settlementId: null,
            groupId: null,
            historyEntryId: null,
            actorUserId: null,
            accountId: null,
            cutOffDate: null,
            householdDebtId: null,
            originKey: null,
            dueDate: null,
            recurringPaymentId: null,
            personalDebtId: null,
            releaseNoteId: props.releaseNoteId,
            amountInCents: null,
            message: RELEASE_NOTE_NOTIFICATION_MESSAGE,
            readAt: null,
            createdAt: props.publishedAt,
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
        | "dueDate"
        | "recurringPaymentId"
        | "personalDebtId"
        | "releaseNoteId"
    > {
        if (props.type === NotificationType.RELEASE_NOTE) return Notification.validatedReleaseNoteOrigin(props);
        if (props.releaseNoteId !== null) {
            throw new DomainValidationError("only a release note notification can reference a release note");
        }
        if (isReminderType(props.type)) return Notification.validatedReminderOrigin(props, props.type);
        if (props.dueDate !== null || props.recurringPaymentId !== null || props.personalDebtId !== null) {
            throw new DomainValidationError("only a payment reminder can reference a due date or its source");
        }
        const notReminder = { dueDate: null, recurringPaymentId: null, personalDebtId: null, releaseNoteId: null };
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
                ...notReminder,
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
                ...notReminder,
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
            ...notReminder,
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

    private static validatedReminderOrigin(props: NotificationProps, type: ReminderNotificationType) {
        if (
            props.settlementId !== null ||
            props.historyEntryId !== null ||
            props.actorUserId !== null ||
            props.cutOffDate !== null
        ) {
            throw new DomainValidationError("a payment reminder cannot reference a settlement or a cut-off");
        }
        const present = SOURCE_FIELDS.filter((field) => props[field] !== null);
        const expected = REMINDER_SOURCES[type].some(
            (fields) => fields.length === present.length && fields.every((field) => present.includes(field)),
        );
        if (!expected) throw new DomainValidationError(`invalid source for ${type}`);
        for (const field of present) requiredText(props[field] ?? "", field);
        if (props.dueDate === null || parseCivilIso(props.dueDate) === null) {
            throw new DomainValidationError("dueDate must be a valid YYYY-MM-DD date");
        }
        return {
            settlementId: null,
            groupId: props.groupId,
            historyEntryId: null,
            actorUserId: null,
            accountId: props.accountId,
            cutOffDate: null,
            householdDebtId: props.householdDebtId,
            originKey: requiredText(props.originKey ?? "", "origin key"),
            dueDate: props.dueDate,
            recurringPaymentId: props.recurringPaymentId,
            personalDebtId: props.personalDebtId,
            releaseNoteId: null,
        };
    }

    private static validatedReleaseNoteOrigin(props: NotificationProps) {
        const others = [
            props.settlementId,
            props.groupId,
            props.historyEntryId,
            props.actorUserId,
            props.accountId,
            props.cutOffDate,
            props.householdDebtId,
            props.originKey,
            props.dueDate,
            props.recurringPaymentId,
            props.personalDebtId,
        ];
        if (others.some((field) => field !== null)) {
            throw new DomainValidationError("a release note notification only references its release note");
        }
        return {
            settlementId: null,
            groupId: null,
            historyEntryId: null,
            actorUserId: null,
            accountId: null,
            cutOffDate: null,
            householdDebtId: null,
            originKey: null,
            dueDate: null,
            recurringPaymentId: null,
            personalDebtId: null,
            releaseNoteId: requiredText(props.releaseNoteId ?? "", "release note id"),
        };
    }
}
