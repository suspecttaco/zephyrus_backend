import { test } from "node:test";
import assert from "node:assert/strict";
import type { Body } from "./support/entities-support.js";
import { paymentBody, withRecurringWorld } from "./support/recurring-payment-http.js";

// Fin de diciembre: el asiento cae en enero, asi que la fecha de pago y la de asiento caen en meses distintos.
const END_OF_YEAR = new Date("2026-12-31T18:00:00.000Z");
const MONTHLY = "/api/v1/reportes/mensual";

const data = (reply: { body: Body }): Body => reply.body.data as Body;

void test("R18: el mensual cuenta el pago confirmado por fecha de pago y categoria, no por fecha de asiento", async () => {
    await withRecurringWorld(
        async (world, app) => {
            const card = await world.card(world.ana);
            const created = await world.payment(
                world.ana,
                paymentBody(card, { payDay: 31, startDate: "2026-10-01", category: "UTILITIES", processingDays: 5 }),
            );
            const confirmed = await world.confirm(world.ana, String(created.id), { occurrenceDate: "2026-12-31" });
            assert.equal(confirmed.status, 201);
            assert.equal((confirmed.body.movement as Body).postedDate, "2027-01-05");

            const december = data(await app.call("GET", `${MONTHLY}?mes=2026-12`, world.ana));
            assert.equal(december.totalExpensesInCents, 59_900);
            assert.deepEqual(december.byCategory, [
                { category: "UTILITIES", categoryName: "Servicios", totalInCents: 59_900 },
            ]);
            const january = data(await app.call("GET", `${MONTHLY}?mes=2027-01`, world.ana));
            assert.equal(january.totalExpensesInCents, 0);
            assert.deepEqual(january.byCategory, []);
        },
        {},
        END_OF_YEAR,
    );
});

void test("R18: un cargo en proceso ya esta en el saldo vivo, en el resumen y en los cortes de la tarjeta", async () => {
    await withRecurringWorld(
        async (world, app) => {
            const card = await world.card(world.ana);
            const created = await world.payment(
                world.ana,
                paymentBody(card, { payDay: 31, startDate: "2026-10-01", processingDays: 5 }),
            );
            await world.confirm(world.ana, String(created.id), { occurrenceDate: "2026-12-31" });

            const summary = await app.call("GET", `/api/v1/cuentas/${card}/resumen`, world.ana);
            assert.equal(summary.body.balanceInCents, 59_900);
            assert.equal(summary.body.availableCreditInCents, 1_000_000 - 59_900);
            assert.equal(summary.body.totalDebtInCents, 59_900);
            const cutoffs = await app.call("GET", "/api/v1/cuentas/cortes", world.ana);
            const [row] = cutoffs.body as unknown as Body[];
            assert.deepEqual(
                [row.accountId, row.balanceInCents, row.availableCreditInCents],
                [card, 59_900, 1_000_000 - 59_900],
            );
            const account = await app.call("GET", `/api/v1/cuentas/${card}`, world.ana);
            assert.equal(account.body.balanceInCents, 59_900);
        },
        {},
        END_OF_YEAR,
    );
});

void test("R18: crear, editar y consultar el calendario de un pago sin confirmar no cambia ninguna lectura de dinero", async () => {
    await withRecurringWorld(
        async (world, app) => {
            const card = await world.card(world.ana);
            const group = await app.seedGroup(world.ana.user);
            const read = async (): Promise<unknown[]> => [
                (await app.call("GET", `${MONTHLY}?mes=2026-12`, world.ana)).body,
                (await app.call("GET", `/api/v1/cuentas/${card}/resumen`, world.ana)).body,
                (await app.call("GET", "/api/v1/cuentas/cortes", world.ana)).body,
                (await app.call("GET", `/api/v1/cuentas/${card}`, world.ana)).body,
                (await app.call("GET", `/api/v1/reportes/balance?grupo=${group.id}`, world.ana)).body,
            ];
            const before = await read();
            const created = await world.payment(world.ana, paymentBody(card, { startDate: "2026-10-01" }));
            await world.put(
                world.ana,
                String(created.id),
                paymentBody(card, { amountInCents: 1, startDate: "2026-10-01" }),
            );
            await world.occurrences(world.ana, "from=2026-12-01&to=2027-06-01");
            await world.list(world.ana);
            assert.deepEqual(await read(), before);
            assert.equal((await app.call("GET", `/api/v1/cuentas/${card}/movimientos`, world.ana)).body.total, 0);
        },
        {},
        END_OF_YEAR,
    );
});

void test("R18: el balance refleja el saldo vivo tras confirmar, aunque el cargo siga en proceso", async () => {
    await withRecurringWorld(
        async (world, app) => {
            const accountId = await world.account(world.ana);
            await world.fund(world.ana, accountId);
            const group = await app.seedGroup(world.ana.user);
            const assets = async (): Promise<unknown> =>
                (
                    ((await app.call("GET", `/api/v1/reportes/balance?grupo=${group.id}`, world.ana)).body.data as Body)
                        .personal as Body
                ).assetsInCents;
            const before = (await assets()) as number;
            const created = await world.payment(
                world.ana,
                paymentBody(accountId, { payDay: 31, startDate: "2026-10-01", processingDays: 5 }),
            );
            const confirmed = await world.confirm(world.ana, String(created.id), { occurrenceDate: "2026-12-31" });
            assert.equal((confirmed.body.posting as Body).status, "IN_PROCESS");
            assert.equal(await assets(), before - 59_900);
        },
        {},
        END_OF_YEAR,
    );
});
