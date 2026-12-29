import { AccountType } from "../../src/domain/enums.js";
import type { DebtWorld } from "./personal-debt-http.js";

export const DEBT_LIFECYCLE_TYPES = [
    "personal_debt.created",
    "personal_debt.collected",
    "personal_debt.collected",
    "personal_debt.settled",
    "personal_debt.created",
    "personal_debt.due_date_changed",
    "personal_debt.cancelled",
    "personal_debt.created",
    "personal_debt.installments_synced",
];

export async function debtLifecycle(w: DebtWorld): Promise<void> {
    const cash = await w.account(w.ana, AccountType.CASH, 1_000);
    const card = await w.account(w.ana, AccountType.CREDIT);
    const contact = await w.contact(w.ana);
    const expense = (concept: string, amountInCents: number) =>
        w.ok(
            w.create(w.ana, {
                contactId: contact,
                concept,
                amountInCents,
                source: { type: "NEW_EXPENSE", accountId: cash, spentInCents: amountInCents, description: concept },
            }),
        );
    const spent = await expense("Cena", 200);
    await w.ok(w.collect(w.ana, String(spent.id), { amountInCents: 50 }));
    await w.ok(w.collect(w.ana, String(spent.id), { amountInCents: 150 }));
    const other = await expense("Otra", 10);
    const due = { dueDate: "2999-01-31" };
    await w.ok(w.call("PATCH", `/api/v1/deudas-personales/${String(other.id)}/vencimiento`, w.ana, due), 200);
    await w.ok(w.cancel(w.ana, String(other.id)), 200);
    const bought = await w.ok(
        w.call("POST", "/api/v1/compras-plazos", w.ana, {
            accountId: card,
            description: "L",
            totalAmountInCents: 3_000,
            totalInstallments: 10,
            monthlyPaymentInCents: 300,
        }),
    );
    await w.ok(
        w.create(w.ana, {
            contactId: contact,
            concept: "L",
            amountInCents: 1_000,
            source: { type: "INSTALLMENT_PURCHASE", installmentPurchaseId: bought.id },
        }),
    );
    await w.ok(w.call("POST", `/api/v1/compras-plazos/${String(bought.id)}/adelantar`, w.ana, { count: 1 }), 200);
}
