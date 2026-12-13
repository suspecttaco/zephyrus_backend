import { test } from "node:test";
import assert from "node:assert/strict";
import { withDashboardWorld } from "./support/dashboard-world.js";
import { seedInstallments, seedRecurring } from "./support/statement-cycle-world.js";

type Row = Record<string, unknown>;

const DECEMBER = { year: 2026, month: 12, day: 1 };

const upcoming = async (w: Parameters<Parameters<typeof withDashboardWorld>[0]>[0], query = ""): Promise<Row> =>
    (await w.board(w.ana, query)).upcoming as Row;
const brief = (items: unknown) =>
    (items as Row[]).map((item) => [item.kind, item.dueDate, item.amountInCents, item.overdue]);

void test("R13: one item of each class ordered by date, with the undated debt at the end", async () => {
    await withDashboardWorld(async (w) => {
        const debit = await w.debit(w.ana, 1_000_000, "Debito");
        const azul = await w.card(w.ana, { name: "Azul" });
        await w.purchase(w.ana, azul);
        await w.card(w.ana, { name: "Verde", cutOffDay: 5, debtInCents: 70_000 });
        const internet = await seedRecurring(w.repos, {
            userId: w.ana.user.id,
            accountId: debit.id,
            payDay: 20,
            startDate: DECEMBER,
        });
        await w.expense(w.carla, [
            [w.ana, 50_000],
            [w.carla, 50_000],
        ]);
        const result = await upcoming(w);
        assert.equal(result.windowDays, 30);
        assert.equal(result.truncated, false);
        assert.deepEqual(brief(result.items), [
            ["INSTALLMENT", "2026-12-15", 40_000, false],
            ["RECURRING_PAYMENT", "2026-12-20", 59_900, false],
            ["CARD_PAYMENT", "2026-12-25", 70_000, false],
            ["DEBT", null, 50_000, false],
        ]);
        const [msi, recurring, cardPayment, debt] = result.items as Row[];
        assert.deepEqual(
            [msi.installmentNumber, msi.totalInstallments, msi.accountName, msi.daysUntilDue],
            [3, 6, "Azul", 3],
        );
        assert.deepEqual(
            [recurring.sourceId, recurring.accountName, recurring.description],
            [internet.id, "Debito", "Internet"],
        );
        assert.deepEqual([cardPayment.accountName, cardPayment.daysUntilDue], ["Verde", 13]);
        assert.deepEqual(
            [debt.sourceId, debt.accountId, debt.daysUntilDue, debt.description],
            [w.group.id, null, null, "Casa"],
        );
    });
});

void test("R13: overdue installments and the one due today are included with the sign of daysUntilDue", async () => {
    await withDashboardWorld(async (w) => {
        const late = await w.card(w.ana, { name: "Atrasada" });
        await seedInstallments(w.repos, late, {
            total: 6,
            charged: 1,
            monthly: 1_000,
            today: { year: 2026, month: 10, day: 1 },
        });
        const today = await w.card(w.ana, { name: "Hoy", cutOffDay: 12 });
        await seedInstallments(w.repos, today, {
            total: 6,
            charged: 2,
            monthly: 2_000,
            today: { year: 2026, month: 10, day: 1 },
        });
        const items = (await upcoming(w)).items as Row[];
        const lateOnes = items.filter((item) => item.accountName === "Atrasada");
        assert.deepEqual(
            [lateOnes[0].dueDate, lateOnes[0].overdue, lateOnes[0].daysUntilDue],
            ["2026-11-15", true, -27],
        );
        assert.deepEqual([lateOnes[1].dueDate, lateOnes[1].overdue], ["2026-12-15", false]);
        const todays = items.find((item) => item.accountName === "Hoy");
        assert.deepEqual([todays?.dueDate, todays?.daysUntilDue, todays?.overdue], ["2026-12-12", 0, false]);
        assert.equal(items[0].accountName, "Atrasada");
    });
});

void test("R13: confirmed occurrences, cancelled purchases and items beyond the window are excluded", async () => {
    await withDashboardWorld(async (w) => {
        const debit = await w.debit(w.ana, 1_000_000);
        const paid = await seedRecurring(w.repos, {
            userId: w.ana.user.id,
            accountId: debit.id,
            payDay: 5,
            name: "Pagado",
        });
        await seedRecurring(w.repos, {
            userId: w.ana.user.id,
            accountId: debit.id,
            payDay: 5,
            startDate: DECEMBER,
            name: "Pendiente",
        });
        await seedRecurring(w.repos, {
            userId: w.ana.user.id,
            accountId: debit.id,
            payDay: 20,
            startDate: DECEMBER,
            name: "Lejano",
        });
        const confirmed = await w.app.call("POST", `/api/v1/pagos-recurrentes/${paid.id}/confirmaciones`, w.ana, {
            occurrenceDate: "2026-12-05",
        });
        assert.equal(confirmed.status, 201, JSON.stringify(confirmed.body));
        const card = await w.card(w.ana, { name: "Azul" });
        const cancelled = await w.purchase(w.ana, card);
        cancelled.cancel();
        await w.repos.installmentPurchaseRepository.save(cancelled);
        const result = await upcoming(w, "upcomingDays=7");
        assert.deepEqual(
            (result.items as Row[]).map((item) => [item.description, item.overdue]),
            [["Pendiente", true]],
        );
        const wider = await upcoming(w, "upcomingDays=8");
        assert.deepEqual(
            (wider.items as Row[]).map((item) => item.description),
            ["Pendiente", "Lejano"],
        );
        assert.equal(wider.windowDays, 8);
    });
});

void test("R13: the installment window follows upcomingDays: 30 gives one charge, 90 gives three", async () => {
    await withDashboardWorld(async (w) => {
        const card = await w.card(w.ana, { name: "Azul" });
        await w.purchase(w.ana, card);
        assert.deepEqual(
            ((await upcoming(w)).items as Row[]).map((item) => item.installmentNumber),
            [3],
        );
        const wide = await upcoming(w, "upcomingDays=90");
        assert.deepEqual(
            (wide.items as Row[]).map((item) => item.dueDate),
            ["2026-12-15", "2027-01-15", "2027-02-15"],
        );
        assert.equal(wide.windowDays, 90);
        assert.equal(((await upcoming(w, "upcomingDays=1")).items as Row[]).length, 0);
    });
});

void test("R13: ties resolve by class order then source id and more than 50 items are cut with the flag", async () => {
    await withDashboardWorld(async (w) => {
        const debit = await w.debit(w.ana, 1_000_000);
        const ids: string[] = [];
        for (let index = 0; index < 51; index += 1) {
            const payment = await seedRecurring(w.repos, {
                userId: w.ana.user.id,
                accountId: debit.id,
                payDay: 20,
                name: `P${String(index)}`,
            });
            ids.push(payment.id);
        }
        const result = await upcoming(w);
        const items = result.items as Row[];
        assert.equal(items.length, 50);
        assert.equal(result.truncated, true);
        assert.deepEqual(
            items.map((item) => item.sourceId),
            [...ids].sort().slice(0, 50),
        );
    });
});
