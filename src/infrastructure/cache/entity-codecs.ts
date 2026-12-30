import type { GroupLedgerEntry } from "../../application/use-cases/get-group-ledger.js";
import type { CrossBalanceDebt } from "../../domain/entities/cross-balance.js";
import { Expense } from "../../domain/entities/expense.js";
import { ExpenseCategory } from "../../domain/entities/expense-category.js";
import { SettlementPayment } from "../../domain/entities/settlement-payment.js";
import { SettlementStatus } from "../../domain/enums.js";
import type { Page } from "../../domain/repositories/pagination.js";
import { Money } from "../../domain/value-objects/money.js";

export interface Codec<T> {
    encode(value: T): string;
    decode(raw: string): T;
}

const ENVELOPE_VERSION = 1;

type Raw = Record<string, unknown>;

function record(value: unknown): Raw {
    if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error("invalid cache entry");
    return value as Raw;
}

function text(raw: Raw, name: string): string {
    const value = raw[name];
    if (typeof value !== "string") throw new Error("invalid cache entry");
    return value;
}

function optionalText(raw: Raw, name: string): string | null {
    const value = raw[name];
    if (value === null) return null;
    return text(raw, name);
}

function integer(raw: Raw, name: string): number {
    const value = raw[name];
    if (typeof value !== "number" || !Number.isSafeInteger(value)) throw new Error("invalid cache entry");
    return value;
}

function enumValue<E extends string>(values: readonly E[], raw: string): E {
    const match = values.find((value) => value === raw);
    if (match === undefined) throw new Error("invalid cache entry");
    return match;
}

function date(raw: Raw, name: string): Date {
    const parsed = new Date(text(raw, name));
    if (Number.isNaN(parsed.getTime())) throw new Error("invalid cache entry");
    return parsed;
}

function optionalDate(raw: Raw, name: string): Date | null {
    return raw[name] === null ? null : date(raw, name);
}

const iso = (value: Date | null): string | null => (value === null ? null : value.toISOString());

function expenseToRaw(expense: Expense): Raw {
    const props = expense.toProps();
    return {
        id: props.id,
        groupId: props.groupId,
        folio: props.folio,
        paidBy: props.paidBy,
        categoryId: props.categoryId,
        customCategory: props.customCategory,
        shoppingListId: props.shoppingListId,
        description: props.description,
        notes: props.notes,
        amountInCents: props.amount.amountInCents,
        date: iso(props.date),
        createdAt: iso(props.createdAt),
        updatedAt: iso(props.updatedAt),
        deletedAt: iso(props.deletedAt),
    };
}

function expenseFromRaw(value: unknown): Expense {
    const raw = record(value);
    return Expense.restore({
        id: text(raw, "id"),
        groupId: text(raw, "groupId"),
        folio: integer(raw, "folio"),
        paidBy: text(raw, "paidBy"),
        categoryId: text(raw, "categoryId"),
        customCategory: raw.customCategory === true,
        shoppingListId: optionalText(raw, "shoppingListId"),
        description: text(raw, "description"),
        notes: optionalText(raw, "notes"),
        amount: Money.fromCents(integer(raw, "amountInCents")),
        date: date(raw, "date"),
        createdAt: date(raw, "createdAt"),
        updatedAt: date(raw, "updatedAt"),
        deletedAt: optionalDate(raw, "deletedAt"),
    });
}

function settlementToRaw(settlement: SettlementPayment): Raw {
    const props = settlement.toProps();
    return {
        id: props.id,
        groupId: props.groupId,
        fromUserId: props.fromUserId,
        toUserId: props.toUserId,
        amountInCents: props.amount.amountInCents,
        status: props.status,
        notes: props.notes,
        paidAt: iso(props.paidAt),
        verifiedAt: iso(props.verifiedAt),
        createdAt: iso(props.createdAt),
        updatedAt: iso(props.updatedAt),
        deletedAt: iso(props.deletedAt),
    };
}

function settlementFromRaw(value: unknown): SettlementPayment {
    const raw = record(value);
    const status = enumValue(Object.values(SettlementStatus), text(raw, "status"));
    return SettlementPayment.restore({
        id: text(raw, "id"),
        groupId: text(raw, "groupId"),
        fromUserId: text(raw, "fromUserId"),
        toUserId: text(raw, "toUserId"),
        amount: Money.fromCents(integer(raw, "amountInCents")),
        status,
        notes: optionalText(raw, "notes"),
        paidAt: optionalDate(raw, "paidAt"),
        verifiedAt: optionalDate(raw, "verifiedAt"),
        createdAt: date(raw, "createdAt"),
        updatedAt: date(raw, "updatedAt"),
        deletedAt: optionalDate(raw, "deletedAt"),
    });
}

function categoryToRaw(category: ExpenseCategory): Raw {
    return {
        id: category.id,
        name: category.name,
        createdAt: category.createdAt.toISOString(),
        updatedAt: category.updatedAt.toISOString(),
    };
}

function categoryFromRaw(value: unknown): ExpenseCategory {
    const raw = record(value);
    return ExpenseCategory.restore({
        id: text(raw, "id"),
        name: text(raw, "name"),
        createdAt: date(raw, "createdAt"),
        updatedAt: date(raw, "updatedAt"),
    });
}

function pageCodec<T>(toRaw: (item: T) => Raw, fromRaw: (value: unknown) => T): Codec<Page<T>> {
    return {
        encode: (page) =>
            JSON.stringify({ v: ENVELOPE_VERSION, total: page.total, items: page.items.map((item) => toRaw(item)) }),
        decode(raw) {
            const envelope = record(JSON.parse(raw));
            if (envelope.v !== ENVELOPE_VERSION) throw new Error("unsupported cache entry version");
            const total = integer(envelope, "total");
            if (total < 0 || !Array.isArray(envelope.items)) throw new Error("invalid cache entry");
            return { total, items: (envelope.items as unknown[]).map((item) => fromRaw(item)) };
        },
    };
}

export const expensePageCodec = pageCodec(expenseToRaw, expenseFromRaw);
export const settlementPageCodec = pageCodec(settlementToRaw, settlementFromRaw);
export const categoryPageCodec = pageCodec(categoryToRaw, categoryFromRaw);

export const sumCodec: Codec<number> = {
    encode: (total) => JSON.stringify({ v: ENVELOPE_VERSION, total }),
    decode(raw) {
        const envelope = record(JSON.parse(raw));
        if (envelope.v !== ENVELOPE_VERSION) throw new Error("unsupported cache entry version");
        return integer(envelope, "total");
    },
};

// Los resultados de reportes son datos planos (números, cadenas, arreglos y objetos): JSON los restituye idénticos.
export function jsonCodec<T>(): Codec<T> {
    return {
        encode: (value) => JSON.stringify(value),
        decode: (raw) => JSON.parse(raw) as T,
    };
}

export interface PlainBalanceDebt {
    debtorId: string;
    creditorId: string;
    amountInCents: number;
}

// CrossBalanceDebt lleva un Money: se guarda como entero y se restituye en la lectura.
export const balanceCodec: Codec<CrossBalanceDebt[]> = {
    encode: (debts) =>
        JSON.stringify(
            debts.map((debt): PlainBalanceDebt => ({
                debtorId: debt.debtorId,
                creditorId: debt.creditorId,
                amountInCents: debt.amount.amountInCents,
            })),
        ),
    decode(raw) {
        const items: unknown = JSON.parse(raw);
        if (!Array.isArray(items)) throw new Error("invalid cache entry");
        return items.map((item): CrossBalanceDebt => {
            const entry = record(item);
            return {
                debtorId: text(entry, "debtorId"),
                creditorId: text(entry, "creditorId"),
                amount: Money.fromCents(integer(entry, "amountInCents")),
            };
        });
    },
};

// La libreta lleva fechas: JSON las vuelve cadenas y aquí se restituyen, validando cada campo.
export const ledgerCodec: Codec<GroupLedgerEntry[]> = {
    encode: (entries) => JSON.stringify(entries.map((entry) => ({ ...entry, date: entry.date.toISOString() }))),
    decode(raw) {
        const items: unknown = JSON.parse(raw);
        if (!Array.isArray(items)) throw new Error("invalid cache entry");
        return items.map((item): GroupLedgerEntry => {
            const entry = record(item);
            const type = text(entry, "type");
            const involved = entry.involvedUserIds;
            if ((type !== "expense" && type !== "loan") || !Array.isArray(involved)) {
                throw new Error("invalid cache entry");
            }
            return {
                type,
                id: text(entry, "id"),
                description: text(entry, "description"),
                amountInCents: integer(entry, "amountInCents"),
                date: date(entry, "date"),
                involvedUserIds: involved.map((id) => {
                    if (typeof id !== "string") throw new Error("invalid cache entry");
                    return id;
                }),
                implicitPayerShareInCents: integer(entry, "implicitPayerShareInCents"),
            };
        });
    },
};
