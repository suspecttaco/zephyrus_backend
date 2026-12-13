import { UTILITIES_CATEGORY_ID } from "./expense-category-catalog.js";

export const MY_SHARE_ORIGINS = ["EXPENSE", "SHOPPING_LIST", "UTILITY", "HOUSEHOLD_DEBT", "LOAN", "PAYMENT"] as const;
export const MY_SHARE_SOURCE_TYPES = [
    "expense",
    "household_debt",
    "loan",
    "loan_payment",
    "household_debt_collection",
    "settlement",
] as const;
export const MY_SHARE_DIRECTIONS = ["owed_to_me", "i_owe"] as const;

export type MyShareOrigin = (typeof MY_SHARE_ORIGINS)[number];
export type MyShareSourceType = (typeof MY_SHARE_SOURCE_TYPES)[number];
export type MyShareDirection = (typeof MY_SHARE_DIRECTIONS)[number];

export interface MyShareLine {
    type: MyShareSourceType;
    origin: MyShareOrigin;
    refId: string;
    counterpartyUserId: string;
    direction: MyShareDirection;
    amountInCents: number;
    description: string;
    date: Date;
    status: string | null;
    categoryId: string | null;
    shoppingListId: string | null;
    shoppingListName: string | null;
}

export interface MyShareCounterparty {
    userId: string;
    netInCents: number;
}

export interface MyShareOriginTotals {
    origin: MyShareOrigin;
    owedToMeInCents: number;
    iOweInCents: number;
    netInCents: number;
    lineCount: number;
}

export interface MyShareTotals {
    netInCents: number;
    iOweInCents: number;
    owedToMeInCents: number;
    counterparties: MyShareCounterparty[];
    byOrigin: MyShareOriginTotals[];
}

// Precedencia fija: una compra de lista que además es un servicio cuenta como lista, porque el vínculo lo eligió el usuario.
export function expenseOrigin(expense: {
    shoppingListId: string | null;
    categoryId: string;
}): Extract<MyShareOrigin, "EXPENSE" | "SHOPPING_LIST" | "UTILITY"> {
    if (expense.shoppingListId !== null) return "SHOPPING_LIST";
    if (expense.categoryId === UTILITIES_CATEGORY_ID) return "UTILITY";
    return "EXPENSE";
}

export function signedCents(line: Pick<MyShareLine, "direction" | "amountInCents">): number {
    return line.direction === "owed_to_me" ? line.amountInCents : -line.amountInCents;
}

function compareText(left: string, right: string): number {
    if (left === right) return 0;
    return left < right ? -1 : 1;
}

export function compareLines(left: MyShareLine, right: MyShareLine): number {
    return (
        right.date.getTime() - left.date.getTime() ||
        compareText(left.type, right.type) ||
        compareText(left.refId, right.refId) ||
        compareText(left.counterpartyUserId, right.counterpartyUserId)
    );
}

export function netsByCounterparty(lines: readonly MyShareLine[]): Map<string, number> {
    const nets = new Map<string, number>();
    for (const line of lines) {
        nets.set(line.counterpartyUserId, (nets.get(line.counterpartyUserId) ?? 0) + signedCents(line));
    }
    return nets;
}

// El neto por par se calcula antes de separar lo que debo de lo que me deben, igual que saldos_cruzados.
export function summarizeMyShare(lines: readonly MyShareLine[]): MyShareTotals {
    const counterparties = [...netsByCounterparty(lines)]
        .filter(([, net]) => net !== 0)
        .map(([userId, netInCents]) => ({ userId, netInCents }))
        .sort((a, b) => Math.abs(b.netInCents) - Math.abs(a.netInCents) || compareText(a.userId, b.userId));
    const owedToMeInCents = counterparties.reduce((sum, row) => sum + Math.max(0, row.netInCents), 0);
    const iOweInCents = counterparties.reduce((sum, row) => sum + Math.max(0, -row.netInCents), 0);
    const byOrigin = MY_SHARE_ORIGINS.map((origin) => {
        const own = lines.filter((line) => line.origin === origin);
        const owed = own.filter((line) => line.direction === "owed_to_me").reduce((s, l) => s + l.amountInCents, 0);
        const owe = own.filter((line) => line.direction === "i_owe").reduce((s, l) => s + l.amountInCents, 0);
        return { origin, owedToMeInCents: owed, iOweInCents: owe, netInCents: owed - owe, lineCount: own.length };
    });
    return { netInCents: owedToMeInCents - iOweInCents, iOweInCents, owedToMeInCents, counterparties, byOrigin };
}

export const MY_SHARE_CONCEPTS = ["LOAN", "HOUSEHOLD_EXPENSE", "SETTLEMENT"] as const;

export type MyShareConcept = (typeof MY_SHARE_CONCEPTS)[number];

export interface ConceptTotals {
    concept: MyShareConcept;
    owedToMeInCents: number;
    iOweInCents: number;
    netInCents: number;
    lineCount: number;
}

export interface CounterpartyBreakdown {
    netInCents: number;
    byConcept: ConceptTotals[];
}

export function conceptOfOrigin(origin: MyShareOrigin): MyShareConcept {
    switch (origin) {
        case "EXPENSE":
        case "SHOPPING_LIST":
        case "UTILITY":
        case "HOUSEHOLD_DEBT":
            return "HOUSEHOLD_EXPENSE";
        case "LOAN":
            return "LOAN";
        case "PAYMENT":
            return "SETTLEMENT";
    }
}

export function breakdownByConcept(lines: readonly MyShareLine[]): ConceptTotals[] {
    return MY_SHARE_CONCEPTS.map((concept) => {
        const own = lines.filter((line) => conceptOfOrigin(line.origin) === concept);
        const owedToMeInCents = own
            .filter((line) => line.direction === "owed_to_me")
            .reduce((sum, line) => sum + line.amountInCents, 0);
        const iOweInCents = own
            .filter((line) => line.direction === "i_owe")
            .reduce((sum, line) => sum + line.amountInCents, 0);
        return {
            concept,
            owedToMeInCents,
            iOweInCents,
            netInCents: owedToMeInCents - iOweInCents,
            lineCount: own.length,
        };
    });
}

export function breakdownByCounterparty(lines: readonly MyShareLine[]): Map<string, CounterpartyBreakdown> {
    const grouped = new Map<string, MyShareLine[]>();
    for (const line of lines)
        grouped.set(line.counterpartyUserId, [...(grouped.get(line.counterpartyUserId) ?? []), line]);
    const nets = netsByCounterparty(lines);
    return new Map(
        [...grouped].map(([userId, own]) => [
            userId,
            { netInCents: nets.get(userId) ?? 0, byConcept: breakdownByConcept(own) },
        ]),
    );
}
