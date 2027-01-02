import { AccountType } from "../../src/domain/enums.js";
import type { Actor, Body } from "./entities-support.js";
import { CONTACTS_PATH } from "./personal-debt-http.js";
import type { DebtWorld } from "./personal-debt-http.js";

const DAY_MS = 86_400_000;

export const daysAgo = (days: number): string => new Date(Date.now() - days * DAY_MS).toISOString();

export function receivablePaths(contactId: string) {
    return {
        view: `${CONTACTS_PATH}/${contactId}/por-cobrar`,
        collect: `${CONTACTS_PATH}/${contactId}/cobros`,
    };
}

export async function bulkWorld(w: DebtWorld, who: Actor = w.ana) {
    const debit = await w.account(who, AccountType.DEBIT, 10_000, "Banco");
    const other = await w.account(who, AccountType.DEBIT, 10_000, "Nomina");
    const card = await w.account(who, AccountType.CREDIT, 0, "Tarjeta");
    const contact = await w.contact(who, "Eva");

    const debtFrom = async (accountId: string, cents: number, age = 1, contactId = contact): Promise<string> => {
        const spent = await w.movement(who, accountId, {
            type: "EXPENSE",
            amountInCents: cents,
            description: "Gasto",
            category: "OTHER",
            date: daysAgo(age),
        });
        const debt = await w.ok(
            w.create(who, {
                contactId,
                concept: `Deuda ${String(cents)}`,
                amountInCents: cents,
                source: { type: "MOVEMENT", movementId: spent.id },
            }),
        );
        return String(debt.id);
    };
    const installmentDebt = async (cents: number): Promise<string> => {
        const purchase = await w.ok(
            w.call("POST", "/api/v1/compras-plazos", who, {
                accountId: card,
                description: "Laptop",
                totalAmountInCents: 3_000,
                totalInstallments: 10,
                monthlyPaymentInCents: 300,
            }),
        );
        const debt = await w.ok(
            w.create(who, {
                contactId: contact,
                concept: "Plazos",
                amountInCents: cents,
                source: { type: "INSTALLMENT_PURCHASE", installmentPurchaseId: purchase.id },
            }),
        );
        return String(debt.id);
    };
    const view = async (contactId = contact): Promise<Body> =>
        w.ok(w.call("GET", receivablePaths(contactId).view, who), 200);
    const send = (body: unknown, headers?: Record<string, string>, contactId = contact, actor: Actor = who) =>
        w.call("POST", receivablePaths(contactId).collect, actor, body, headers);

    return { debit, other, card, contact, debtFrom, installmentDebt, view, send };
}

export type BulkWorld = Awaited<ReturnType<typeof bulkWorld>>;

export const rowsOf = (body: Body, key: string): Body[] => body[key] as Body[];
