import { test } from "node:test";
import assert from "node:assert/strict";
import { rows } from "./support/entities-support.js";
import type { Body } from "./support/entities-support.js";
import { ACCOUNTS, paymentBody, withRecurringWorld } from "./support/recurring-payment-http.js";

// Reloj fijo: hoy es el 12 de diciembre de 2026 en la zona de negocio.
const TODAY = new Date("2026-12-12T18:00:00.000Z");

void test("R21: el flujo del caso real de los pagos recurrentes sobre el servidor real en memoria", async () => {
    await withRecurringWorld(
        async (world, app) => {
            const card = await world.card(world.ana);
            const internet = await world.create(
                world.ana,
                paymentBody(card, { startDate: "2026-10-01", category: "UTILITIES", processingDays: 4 }),
            );
            assert.equal(internet.status, 201);
            assert.equal(internet.body.nextDueDate, "2026-12-12");
            const id = String(internet.body.id);

            const calendar = await world.occurrences(world.ana, "from=2026-12-01&to=2027-01-20");
            assert.deepEqual(
                rows(calendar.body).map((row) => [row.date, row.status]),
                [
                    ["2026-12-12", "UPCOMING"],
                    ["2027-01-12", "UPCOMING"],
                ],
            );

            const confirmed = await world.confirm(world.ana, id, { occurrenceDate: "2026-12-12" });
            assert.equal(confirmed.status, 201);
            assert.deepEqual(confirmed.body.posting, {
                status: "IN_PROCESS",
                paidDate: "2026-12-12",
                postedDate: "2026-12-16",
                statement: {
                    cutOffDate: "2027-01-15",
                    paymentDueDate: "2027-02-04",
                    paidDateCutOffDate: "2026-12-15",
                    shiftedToNextCycle: true,
                },
            });
            const movement = confirmed.body.movement as Body;
            const movementUrl = `${ACCOUNTS}/${card}/movimientos/${String(movement.id)}`;

            const corrected = await app.call("PUT", movementUrl, world.ana, {
                accountId: card,
                type: "EXPENSE",
                amountInCents: 59_900,
                description: "Internet",
                category: "UTILITIES",
                date: movement.date,
                postedDate: "2026-12-12",
            });
            assert.equal(corrected.status, 200);
            assert.equal(corrected.body.recurringPaymentId, id);
            const after = await world.occurrences(world.ana, "from=2026-12-01&to=2027-01-01");
            const [december] = rows(after.body);
            assert.equal(december.status, "CONFIRMED");
            assert.deepEqual(december.posting, {
                status: "POSTED",
                paidDate: "2026-12-12",
                postedDate: "2026-12-12",
                statement: {
                    cutOffDate: "2026-12-15",
                    paymentDueDate: "2027-01-04",
                    paidDateCutOffDate: "2026-12-15",
                    shiftedToNextCycle: false,
                },
            });

            assert.equal((await world.confirm(world.ana, id, { occurrenceDate: "2026-12-12" })).status, 409);

            const edited = await world.put(
                world.ana,
                id,
                paymentBody(card, { name: "Fibra", amountInCents: 70_000, startDate: "2026-10-01" }),
            );
            assert.equal(edited.status, 200);
            assert.equal(edited.body.nextDueDate, "2027-01-12");

            assert.equal((await world.get(world.beto, id)).status, 404);
            assert.equal((await world.confirm(world.beto, id, { occurrenceDate: "2027-01-12" })).status, 404);
            assert.equal((await world.remove(world.beto, id)).status, 404);

            assert.equal((await world.remove(world.ana, id)).status, 204);
            const kept = await app.call("GET", movementUrl, world.ana);
            assert.equal(kept.status, 200);
            assert.deepEqual([kept.body.recurringPaymentId, kept.body.occurrenceDate], [null, null]);
            assert.equal((await world.list(world.ana)).body.total, 0);
            assert.equal((await app.call("GET", `${ACCOUNTS}/${card}`, world.ana)).body.balanceInCents, 59_900);
        },
        {},
        TODAY,
    );
});
