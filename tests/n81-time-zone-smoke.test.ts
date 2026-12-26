import { test } from "node:test";
import assert from "node:assert/strict";
import { addAccount, addMovement } from "./support/report-facts.js";
import type { Body } from "./support/entities-support.js";
import { seedCard } from "./support/statement-cycle-world.js";
import { MAZATLAN, MEXICO_CITY, withTimeZoneWorld } from "./support/time-zone-world.js";

// Recorrido completo de N81 con reloj inyectado: nada depende de la fecha ni de la zona de la maquina.
void test("N81 smoke: elegir zona, comprar a las 23:30 del dia anterior al corte y ver cortes, ciclo, tablero y reporte en esa zona", async () => {
    await withTimeZoneWorld(async (world) => {
        const { app, ana, beto } = world;
        const zones = (await app.call("GET", "/api/v1/zonas-horarias", ana)).body.data as { code: string }[];
        assert.ok(zones.some((zone) => zone.code === MAZATLAN));

        assert.equal(await world.zoneOf(ana), MEXICO_CITY);
        const saved = await world.setZone(ana, MAZATLAN);
        assert.equal(saved.timeZone, MAZATLAN);
        assert.equal(await world.zoneOf(beto), MEXICO_CITY);

        const card = await seedCard(world.repos, ana.user.id, { cutOffDay: 15, paymentDueDays: 20 });
        const theirs = await seedCard(world.repos, beto.user.id, { cutOffDay: 15, paymentDueDays: 20 });
        world.clock.set("2026-12-15T06:35:00Z");
        const body = {
            type: "EXPENSE",
            amountInCents: 4_200,
            description: "Cena",
            date: "2026-12-15T06:30:00.000Z",
        };
        const mine = await app.call("POST", `/api/v1/cuentas/${card.id}/movimientos`, ana, body);
        const other = await app.call("POST", `/api/v1/cuentas/${theirs.id}/movimientos`, beto, body);
        assert.equal(mine.status, 201);
        assert.equal(other.status, 201);

        const cutoffs = async (who: typeof ana) =>
            ((await app.call("GET", "/api/v1/cuentas/cortes", who)).body as unknown as Body[])[0];
        assert.equal((await cutoffs(ana)).daysUntilCutOff, 1);
        assert.equal((await cutoffs(beto)).daysUntilCutOff, 0);

        const closing = await app.call("GET", `/api/v1/cuentas/${card.id}/ciclos?cutOffDate=2026-12-15`, ana);
        assert.deepEqual(
            (closing.body.data as Body[]).map((row) => (row.posting as Body).paidDate),
            ["2026-12-14"],
        );
        const next = await app.call("GET", `/api/v1/cuentas/${theirs.id}/ciclos?cutOffDate=2027-01-15`, beto);
        assert.deepEqual(
            (next.body.data as Body[]).map((row) => (row.posting as Body).paidDate),
            ["2026-12-15"],
        );

        assert.equal((await app.call("GET", "/api/v1/tablero", ana)).body.today, "2026-12-14");
        assert.equal((await app.call("GET", "/api/v1/tablero", beto)).body.today, "2026-12-15");

        const report = (await app.call("GET", "/api/v1/reportes/mensual", ana)).body.data as Body;
        assert.deepEqual([report.month, report.timeZone], ["2026-12", MAZATLAN]);

        const nominaAna = await addAccount(world.repos, { userId: ana.user.id, name: "Nomina" });
        await addMovement(world.repos, nominaAna.id, { amountInCents: 9, date: new Date("2026-12-01T06:30:00Z") });
        const november = (await app.call("GET", "/api/v1/reportes/mensual?mes=2026-11", ana)).body.data as Body;
        assert.equal(november.totalExpensesInCents, 9);

        const reset = await world.setZone(ana, null);
        assert.equal(reset.timeZone, MEXICO_CITY);
        assert.equal((await cutoffs(ana)).daysUntilCutOff, 0);
    });
});
