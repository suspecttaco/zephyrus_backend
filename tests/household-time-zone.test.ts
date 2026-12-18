import { test } from "node:test";
import assert from "node:assert/strict";
import { startEntitiesApp } from "./support/entities-support.js";
import type { Body } from "./support/entities-support.js";
import { reportsHttpWorld } from "./support/reports-http.js";
import { MAZATLAN, MEXICO_CITY } from "./support/time-zone-world.js";

async function withHousehold(run: (world: Awaited<ReturnType<typeof reportsHttpWorld>>) => Promise<void>) {
    const now = new Date("2026-12-05T18:00:00Z");
    const app = await startEntitiesApp({ now: () => now });
    try {
        await run(await reportsHttpWorld(app));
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

void test("N81 R13: dos miembros en zonas distintas ven el mismo gasto en el mes de su zona y los saldos coinciden", async () => {
    await withHousehold(async (world) => {
        await setZone(world, world.ana, MAZATLAN);
        await setZone(world, world.beto, MEXICO_CITY);
        const expense = await world.spend({
            paidBy: world.ana,
            amountInCents: 1_000,
            shares: [
                [world.ana, 500],
                [world.beto, 500],
            ],
            date: new Date("2026-12-01T06:30:00Z"),
        });
        await world.owes(world.beto, world.ana, 500);
        const ids = async (who: typeof world.ana, month: string) =>
            (
                (await world.app.call("GET", `/api/v1/gastos?grupo=${world.group.id}&mes=${month}`, who)).body
                    .data as Body[]
            ).map((row) => row.id);
        assert.deepEqual(await ids(world.ana, "2026-11"), [expense.id]);
        assert.deepEqual(await ids(world.ana, "2026-12"), []);
        assert.deepEqual(await ids(world.beto, "2026-11"), []);
        assert.deepEqual(await ids(world.beto, "2026-12"), [expense.id]);

        const net = async (who: typeof world.ana) => {
            const reply = await world.get("balance", who, "from=2026-11-01T00:00:00Z&to=2027-01-01T00:00:00Z");
            return (reply.body.data as Body).household;
        };
        assert.deepEqual(await net(world.ana), await net(world.beto));
    });
});

void test("N81 R13: el instante del gasto no cambia con la zona de quien lo ve", async () => {
    await withHousehold(async (world) => {
        await setZone(world, world.ana, MAZATLAN);
        const expense = await world.spend({ amountInCents: 1_000, date: new Date("2026-12-01T06:30:00Z") });
        for (const who of [world.ana, world.beto]) {
            const reply = await world.app.call("GET", `/api/v1/gastos?grupo=${world.group.id}`, who);
            const [row] = reply.body.data as Body[];
            assert.equal(row.id, expense.id);
            assert.equal(row.date, "2026-12-01T06:30:00.000Z");
        }
    });
});

void test("N81 R13: los presupuestos filtrados por mes usan la zona del solicitante", async () => {
    await withHousehold(async (world) => {
        await setZone(world, world.ana, MAZATLAN);
        await setZone(world, world.beto, MEXICO_CITY);
        await world.budget({
            limitAmountInCents: 5_000,
            periodStart: new Date("2026-12-01T07:00:00Z"),
            periodEnd: new Date("2027-01-01T07:00:00Z"),
        });
        const count = async (who: typeof world.ana, month: string) =>
            (
                (await world.app.call("GET", `/api/v1/presupuestos?grupo=${world.group.id}&mes=${month}`, who)).body
                    .data as Body[]
            ).length;
        assert.equal(await count(world.ana, "2026-12"), 1);
        assert.equal(await count(world.ana, "2026-11"), 0);
    });
});
