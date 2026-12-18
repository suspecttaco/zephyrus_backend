import { test } from "node:test";
import assert from "node:assert/strict";
import { addAccount, addMovement } from "./support/report-facts.js";
import type { Body } from "./support/entities-support.js";
import { MAZATLAN, MEXICO_CITY, withTimeZoneWorld } from "./support/time-zone-world.js";

const PATH = "/api/v1/reportes/mensual";
const data = (body: Body): Body => body.data as Body;

void test("N81 R12: sin mes el reporte mensual usa el mes en curso de la zona del solicitante y devuelve esa zona en timeZone", async () => {
    await withTimeZoneWorld(async (world) => {
        await world.setZone(world.ana, MAZATLAN);
        await world.setZone(world.beto, MEXICO_CITY);
        world.clock.set("2026-12-01T06:30:00Z");
        const mine = data((await world.app.call("GET", PATH, world.ana)).body);
        assert.deepEqual(
            [mine.month, mine.timeZone, mine.from, mine.to],
            ["2026-11", "America/Mazatlan", "2026-11-01T07:00:00.000Z", "2026-12-01T07:00:00.000Z"],
        );
        const theirs = data((await world.app.call("GET", PATH, world.beto)).body);
        assert.deepEqual(
            [theirs.month, theirs.timeZone, theirs.from, theirs.to],
            ["2026-12", "America/Mexico_City", "2026-12-01T06:00:00.000Z", "2027-01-01T06:00:00.000Z"],
        );
    });
});

void test("N81 R12: el mes pedido se interpreta en la zona del usuario y las fronteras cambian con ella", async () => {
    await withTimeZoneWorld(async (world) => {
        await world.setZone(world.ana, MAZATLAN);
        const account = await addAccount(world.repos, { userId: world.ana.user.id, name: "Nomina" });
        const accountBeto = await addAccount(world.repos, { userId: world.beto.user.id, name: "Nomina" });
        for (const id of [account.id, accountBeto.id]) {
            await addMovement(world.repos, id, { amountInCents: 700, date: new Date("2026-12-01T06:30:00Z") });
        }
        const total = async (who: typeof world.ana, month: string) =>
            data((await world.app.call("GET", `${PATH}?mes=${month}`, who)).body).totalExpensesInCents;
        assert.equal(await total(world.ana, "2026-11"), 700);
        assert.equal(await total(world.ana, "2026-12"), 0);
        assert.equal(await total(world.beto, "2026-11"), 0);
        assert.equal(await total(world.beto, "2026-12"), 700);
    });
});

void test("N81 R12: un movimiento a las 23:59 y otro a las 00:00 locales de UTC-7 caen en meses distintos", async () => {
    await withTimeZoneWorld(async (world) => {
        await world.setZone(world.ana, MAZATLAN);
        const account = await addAccount(world.repos, { userId: world.ana.user.id, name: "Nomina" });
        await addMovement(world.repos, account.id, { amountInCents: 3, date: new Date("2026-12-01T06:59:00Z") });
        await addMovement(world.repos, account.id, { amountInCents: 5, date: new Date("2026-12-01T07:00:00Z") });
        const total = async (month: string) =>
            data((await world.app.call("GET", `${PATH}?mes=${month}`, world.ana)).body).totalExpensesInCents;
        assert.equal(await total("2026-11"), 3);
        assert.equal(await total("2026-12"), 5);
    });
});

void test("N81 R16: sin zona guardada el reporte sigue en America/Mexico_City", async () => {
    await withTimeZoneWorld(async (world) => {
        const reply = await world.app.call("GET", `${PATH}?mes=2026-12`, world.ana);
        const report = data(reply.body);
        assert.deepEqual([report.timeZone, report.from], ["America/Mexico_City", "2026-12-01T06:00:00.000Z"]);
    });
});
