import { InvalidExpenseError } from "../errors.js";
import { assertFolio } from "../expense-folio.js";
import { assertActive, latest, optionalText, requiredText, validDate, validDeletionTime } from "../text.js";
import { Money } from "../value-objects/money.js";

export interface ExpenseProps {
    id: string;
    groupId: string;
    folio: number;
    paidBy: string;
    categoryId: string;
    // `categoryId` es una categoría propia del hogar y no una predeterminada del catálogo.
    customCategory?: boolean;
    shoppingListId: string | null;
    description: string;
    notes: string | null;
    amount: Money;
    date: Date;
    createdAt: Date;
    updatedAt: Date;
    deletedAt: Date | null;
}

export interface ExpenseChanges {
    categoryId?: string;
    customCategory?: boolean;
    shoppingListId?: string | null;
    description?: string;
    notes?: string | null;
    amountInCents?: number;
    date?: Date;
}

export interface NewExpenseFields {
    description: string;
    notes?: string | null;
    amountInCents: number;
    date?: Date;
}

export interface ValidatedExpenseFields {
    description: string;
    notes: string | null;
    amount: Money;
    date: Date;
}

export function positiveAmount(cents: number, label: string): Money {
    if (!Number.isInteger(cents) || cents <= 0) {
        throw new InvalidExpenseError(`${label} must be a positive integer number of cents`);
    }
    return Money.fromCents(cents);
}

export class Expense {
    readonly id: string;
    readonly groupId: string;
    readonly folio: number;
    readonly paidBy: string;
    readonly categoryId: string;
    readonly customCategory: boolean;
    readonly shoppingListId: string | null;
    readonly description: string;
    readonly notes: string | null;
    readonly amount: Money;
    readonly date: Date;
    readonly createdAt: Date;
    readonly updatedAt: Date;
    readonly deletedAt: Date | null;

    private constructor(props: ExpenseProps) {
        this.id = props.id;
        this.groupId = props.groupId;
        this.folio = props.folio;
        this.paidBy = props.paidBy;
        this.categoryId = props.categoryId;
        this.customCategory = props.customCategory ?? false;
        this.shoppingListId = props.shoppingListId;
        this.description = props.description;
        this.notes = props.notes;
        this.amount = props.amount;
        this.date = props.date;
        this.createdAt = props.createdAt;
        this.updatedAt = props.updatedAt;
        this.deletedAt = props.deletedAt;
    }

    isDeleted(): boolean {
        return this.deletedAt !== null;
    }

    toProps(): ExpenseProps {
        return {
            id: this.id,
            groupId: this.groupId,
            folio: this.folio,
            paidBy: this.paidBy,
            categoryId: this.categoryId,
            customCategory: this.customCategory,
            shoppingListId: this.shoppingListId,
            description: this.description,
            notes: this.notes,
            amount: this.amount,
            date: this.date,
            createdAt: this.createdAt,
            updatedAt: this.updatedAt,
            deletedAt: this.deletedAt,
        };
    }

    with(changes: ExpenseChanges): Expense {
        assertActive(this.deletedAt);
        return new Expense({
            ...this.toProps(),
            categoryId: changes.categoryId ?? this.categoryId,
            customCategory: changes.categoryId === undefined ? this.customCategory : (changes.customCategory ?? false),
            shoppingListId: changes.shoppingListId === undefined ? this.shoppingListId : changes.shoppingListId,
            description:
                changes.description === undefined
                    ? this.description
                    : requiredText(changes.description, "expense description"),
            notes: changes.notes === undefined ? this.notes : optionalText(changes.notes),
            amount: changes.amountInCents === undefined ? this.amount : positiveAmount(changes.amountInCents, "amount"),
            date: changes.date === undefined ? this.date : validDate(changes.date, "expense date"),
            updatedAt: latest(this.createdAt),
        });
    }

    softDeleted(at: Date): Expense {
        const deletedAt = validDeletionTime(at, this.createdAt, this.deletedAt);
        return new Expense({ ...this.toProps(), updatedAt: deletedAt, deletedAt });
    }

    static validate(props: NewExpenseFields, createdAt: Date = new Date()): ValidatedExpenseFields {
        return {
            description: requiredText(props.description, "expense description"),
            notes: optionalText(props.notes),
            amount: positiveAmount(props.amountInCents, "expense amount"),
            date: validDate(props.date ?? createdAt, "expense date"),
        };
    }

    static create(
        props: NewExpenseFields & {
            id: string;
            groupId: string;
            folio: number;
            paidBy: string;
            categoryId: string;
            customCategory?: boolean;
            shoppingListId?: string | null;
        },
    ): Expense {
        const createdAt = new Date();
        return new Expense({
            id: props.id,
            groupId: props.groupId,
            folio: assertFolio(props.folio),
            paidBy: props.paidBy,
            categoryId: props.categoryId,
            customCategory: props.customCategory,
            shoppingListId: props.shoppingListId ?? null,
            ...Expense.validate(props, createdAt),
            createdAt,
            updatedAt: createdAt,
            deletedAt: null,
        });
    }

    static restore(props: ExpenseProps): Expense {
        return new Expense(props);
    }
}
