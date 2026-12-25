import { test } from "node:test";
import assert from "node:assert/strict";
import { withDashboardWorld } from "./support/dashboard-world.js";
import { seedRecurring } from "./support/statement-cycle-world.js";

type Row = Record<string, unknown>;

void test("R14: every block equals the answer of its source endpoint over the same world", async () => {
    await withDashboardWorld(async (w) => {
        const { azul, cash } = await w.designExample();
        const debit = await w.debit(w.ana, 10_000, "Corriente");
        await seedRecurring(w.repos, { userId: w.ana.user.id, accountId: debit.id, payDay: 20 });
        await seedRecurring(w.repos, {
            userId: w.ana.user.id,
            accountId: cash.id,
            payDay: 25,
            name: "Gimnasio",
            amountInCents: 80_000,
        });
        const body = await w.board(w.ana);
        const call = async (path: string): Promise<Row> => {
            const reply = await w.app.call("GET", path, w.ana);
            assert.equal(reply.status, 200, path);
            return reply.body;
        };

        const group = await w.app.seedGroup(w.ana.user);
        const balance = ((await call(`/api/v1/reportes/balance?grupo=${group.id}`)).data as Row).personal as Row;
        assert.equal((body.accounts as Row).netWorthInCents, balance.netWorthInCents);

        const cutoffs = (await w.app.call("GET", "/api/v1/cuentas/cortes", w.ana)).body as unknown as Row[];
        const summary = await call(`/api/v1/cuentas/${azul.id}/resumen`);
        const card =
            ((body.owes as Row).cards as Row[]).find((row) => row.accountId === azul.id) ?? assert.fail("card missing");
        assert.equal(card.nextPaymentDueDate, cutoffs.find((row) => row.accountId === azul.id)?.nextPaymentDueDate);
        assert.equal(card.totalDebtInCents, summary.totalDebtInCents);

        const cycle = await call(`/api/v1/cuentas/${azul.id}/ciclos?cutOffDate=2027-01-15`);
        const projected = (cycle.projected as Row[]).filter((item) => item.kind === "INSTALLMENT");
        const items = ((body.upcoming as Row).items as Row[]).filter((item) => item.kind === "INSTALLMENT");
        assert.deepEqual(
            items.map((item) => [item.sourceId, item.dueDate, item.amountInCents, item.installmentNumber]),
            projected.map((item) => [item.sourceId, item.date, item.amountInCents, item.installmentNumber]),
        );

        const occurrences = await call("/api/v1/pagos-recurrentes/ocurrencias?from=2026-11-12&to=2027-01-12&limit=100");
        const expected = (occurrences.data as Row[])
            .filter((o) => o.status !== "CONFIRMED")
            .map((o) => [o.paymentId, o.date, o.amountInCents]);
        const actual = ((body.upcoming as Row).items as Row[])
            .filter((item) => item.kind === "RECURRING_PAYMENT")
            .map((item) => [item.sourceId, item.dueDate, item.amountInCents]);
        assert.deepEqual(
            actual,
            expected.filter((row) => String(row[1]) >= "2026-11-12" && String(row[1]) <= "2027-01-11"),
        );

        const share = (await call(w.path())).data as Row;
        const house = ((body.owed as Row).households as Row[])[0];
        assert.deepEqual([house.owedToMeInCents, house.netInCents], [share.owedToMeInCents, share.netInCents]);
        const debts = await call("/api/v1/deudas-personales/resumen");
        assert.equal((body.owed as Row).personalDebtsInCents, debts.totalRemainingInCents);

        const movements = await call(
            "/api/v1/movimientos?includeTotals=true&limit=10&from=2026-12-01T06:00:00.000Z&to=2027-01-01T06:00:00.000Z",
        );
        assert.deepEqual(body.monthMovements, movements.totals);
        const recent = await call("/api/v1/movimientos?limit=10");
        assert.deepEqual(body.recentMovements, recent.data);
    });
});
