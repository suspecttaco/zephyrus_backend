import type { HouseholdDebtWorld } from "./household-debt-http.js";

export const HOUSEHOLD_DEBT_LIFECYCLE_TYPES = [
    "household_debt.created",
    "household_debt.created",
    "household_debt.disputed",
    "household_debt.dispute_withdrawn",
    "household_debt.disputed",
    "household_debt.dispute_resolved",
    "household_debt.collected",
    "household_debt.collected",
    "household_debt.settled",
    "household_debt.due_date_changed",
    "household_debt.cancelled",
];

// Recorre los siete tipos: la primera deuda se disputa, se retira, se vuelve a disputar, se mantiene y se cobra hasta
// saldarla; la segunda se anula.
export async function householdDebtLifecycle(w: HouseholdDebtWorld): Promise<void> {
    const first = String((await w.debt()).id);
    const second = String(
        (await w.debt(w.beto, w.newExpenseBody({ debtorId: w.dora.user.id, amountInCents: 500 }))).id,
    );
    await w.dispute(w.carla, first);
    await w.withdraw(w.carla, first);
    await w.dispute(w.carla, first);
    await w.resolve(w.beto, first, "KEEP");
    await w.collect(w.beto, first, 1_000);
    await w.collect(w.beto, first, 2_000);
    await w.app.call("PATCH", `/api/v1/deudas-hogar/${second}/vencimiento`, w.beto, { dueDate: "2999-01-31" });
    await w.cancel(w.beto, second);
}
