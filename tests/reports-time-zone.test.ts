import { test } from "node:test";
import assert from "node:assert/strict";
import { startEntitiesApp } from "./support/entities-support.js";
import type { Body } from "./support/entities-support.js";
import { reportsHttpWorld } from "./support/reports-http.js";
import { MAZATLAN, MEXICO_CITY } from "./support/time-zone-world.js";

async function withReports(
    run: (world: Awaited<ReturnType<typeof reportsHttpWorld>>, clock: { now: Date }) => Promise<void>,
    start = "2026-12-01T06:30:00Z",
): Promise<void> {
    const clock = { now: new Date(start) };
    const app = await startEntitiesApp({ now: () => clock.now });
    try {
        await run(await reportsHttpWorld(app), clock);
    } finally {
        await app.close();
    }
}

const setZone = async (world: Awaited<ReturnType<typeof reportsHttpWorld>>, who: typeof world.ana, zone: string) => {
    const reply = await world.app.call("PATCH", `/api/v1/usuarios/${who.user.id}/preferencias`, who, {
        timeZone: zone,
    });
    assert.equal(reply.status, 200);
};

const period = (reply: { body: Body }): Body => (reply.body.data as Body).period as Body;

void test("N81 R12: balance sin mes toma el mes en curso de la zona de quien consulta", async () => {
    await withReports(async (world) => {
        await setZone(world, world.ana, MAZATLAN);
        await setZone(world, world.beto, MEXICO_CITY);
        const mine = period(await world.get("balance", world.ana, ""));
        const theirs = period(await world.get("balance", world.beto, ""));
        assert.deepEqual([mine.from, mine.to], ["2026-11-01T07:00:00.000Z", "2026-12-01T07:00:00.000Z"]);
        assert.deepEqual([theirs.from, theirs.to], ["2026-12-01T06:00:00.000Z", "2027-01-01T06:00:00.000Z"]);
    });
});

void test("N81 R12: un gasto a las 23:30 locales de UTC-7 cuenta en noviembre para quien esta en UTC-7 y en diciembre para UTC-6", async () => {
    await withReports(async (world) => {
        await setZone(world, world.ana, MAZATLAN);
        await setZone(world, world.beto, MEXICO_CITY);
        await world.spend({ amountInCents: 900, shares: [[world.ana, 900]], date: new Date("2026-12-01T06:30:00Z") });
        const expenses = async (who: typeof world.ana, month: string) =>
            ((await world.get("balance", who, `mes=${month}`)).body.data as Body).period as Body;
        assert.equal((await expenses(world.ana, "2026-11")).expensesInCents, 900);
        assert.equal((await expenses(world.ana, "2026-12")).expensesInCents, 0);
        assert.equal((await expenses(world.beto, "2026-11")).expensesInCents, 0);
        assert.equal((await expenses(world.beto, "2026-12")).expensesInCents, 900);
    });
});

void test("N81 R12: from y to explicitos no cambian con la zona", async () => {
    await withReports(async (world) => {
        const query = "from=2026-11-01T00:00:00.000Z&to=2026-12-01T00:00:00.000Z";
        const before = period(await world.get("balance", world.ana, query));
        await setZone(world, world.ana, "Pacific/Kiritimati");
        const after = period(await world.get("balance", world.ana, query));
        assert.deepEqual([before.from, before.to], [after.from, after.to]);
        assert.deepEqual([after.from, after.to], ["2026-11-01T00:00:00.000Z", "2026-12-01T00:00:00.000Z"]);
    });
});

void test("N81 R12: la serie de analitica sin filtros termina en el mes en curso de la zona del solicitante", async () => {
    await withReports(async (world) => {
        await setZone(world, world.ana, MAZATLAN);
        await setZone(world, world.beto, MEXICO_CITY);
        const months = async (who: typeof world.ana) =>
            ((await world.get("analitica", who, "")).body.data as Body).series as Body[];
        const mine = await months(world.ana);
        const theirs = await months(world.beto);
        assert.equal(mine.at(-1)?.month, "2026-11");
        assert.equal(theirs.at(-1)?.month, "2026-12");
        assert.equal(mine.length, 6);
    });
});

void test("N81 R12: la cache de analitica distingue la zona: dos usuarios con el mismo periodo calculado ven sus meses", async () => {
    await withReports(async (world) => {
        await setZone(world, world.ana, MAZATLAN);
        await setZone(world, world.beto, MEXICO_CITY);
        const query = "from=2026-11-15T00:00:00.000Z&to=2026-12-01T06:30:00.000Z";
        const series = async (who: typeof world.ana) =>
            (((await world.get("analitica", who, query)).body.data as Body).series as Body[]).map((row) => row.month);
        assert.deepEqual(await series(world.ana), ["2026-11"]);
        assert.deepEqual(await series(world.beto), ["2026-11", "2026-12"]);
    });
});
