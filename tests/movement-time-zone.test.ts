import { test } from "node:test";
import assert from "node:assert/strict";
import { seedCard } from "./support/statement-cycle-world.js";
import type { Body } from "./support/entities-support.js";
import { MAZATLAN, MEXICO_CITY, withTimeZoneWorld } from "./support/time-zone-world.js";
import type { TimeZoneWorld } from "./support/time-zone-world.js";

const ACCOUNTS = "/api/v1/cuentas";
// 23:30 del 14 de diciembre en UTC-7 y 00:30 del 15 en UTC-6.
const LATE_PURCHASE = "2026-12-15T06:30:00.000Z";

const movement = (extra: Body = {}): Body => ({
    type: "EXPENSE",
    amountInCents: 2_500,
    description: "Cena",
    date: LATE_PURCHASE,
    ...extra,
});

async function cardFor(world: TimeZoneWorld, who: typeof world.ana): Promise<string> {
    const card = await seedCard(world.repos, who.user.id, { cutOffDay: 15 });
    return card.id;
}

void test("N81 R7: postedDate se valida contra el dia civil de la zona del dueno (el dia 14 en UTC-7)", async () => {
    await withTimeZoneWorld(async (world) => {
        world.clock.set("2026-12-16T00:00:00Z");
        await world.setZone(world.ana, MAZATLAN);
        await world.setZone(world.beto, MEXICO_CITY);
        const anaCard = await cardFor(world, world.ana);
        const betoCard = await cardFor(world, world.beto);
        const post = (who: typeof world.ana, card: string, postedDate: string) =>
            world.app.call("POST", `${ACCOUNTS}/${card}/movimientos`, who, movement({ postedDate }));

        assert.equal((await post(world.ana, anaCard, "2026-12-14")).status, 201);
        assert.equal((await post(world.beto, betoCard, "2026-12-14")).status, 400);
        assert.equal((await post(world.ana, anaCard, "2027-01-13")).status, 201);
        assert.equal((await post(world.ana, anaCard, "2027-01-14")).status, 400);
        assert.equal((await post(world.beto, betoCard, "2027-01-14")).status, 201);
        assert.equal((await post(world.beto, betoCard, "2027-01-15")).status, 400);
    });
});

void test("N81 R7: el mismo movimiento de 06:30Z en un usuario en UTC-7 sin postedDate sigue siendo del dia 14 en el listado de ciclos", async () => {
    await withTimeZoneWorld(async (world) => {
        world.clock.set("2026-12-16T00:00:00Z");
        await world.setZone(world.ana, MAZATLAN);
        const card = await cardFor(world, world.ana);
        const created = await world.app.call("POST", `${ACCOUNTS}/${card}/movimientos`, world.ana, movement());
        assert.equal(created.status, 201);
        assert.equal(created.body.postedDate, null);
        const view = await world.app.call("GET", `/api/v1/cuentas/${card}/ciclos?cutOffDate=2026-12-15`, world.ana);
        const [entry] = view.body.data as Body[];
        assert.equal(entry.id, created.body.id);
        assert.equal((entry.posting as Body).paidDate, "2026-12-14");
    });
});

void test("N81 R7: editar un movimiento valida postedDate con la zona del dueno", async () => {
    await withTimeZoneWorld(async (world) => {
        world.clock.set("2026-12-16T00:00:00Z");
        await world.setZone(world.ana, MAZATLAN);
        await world.setZone(world.beto, MEXICO_CITY);
        const anaCard = await cardFor(world, world.ana);
        const betoCard = await cardFor(world, world.beto);
        const edit = async (who: typeof world.ana, card: string, postedDate: string) => {
            const created = await world.app.call("POST", `${ACCOUNTS}/${card}/movimientos`, who, movement());
            assert.equal(created.status, 201);
            return world.app.call("PUT", `${ACCOUNTS}/${card}/movimientos/${String(created.body.id)}`, who, {
                ...movement({ postedDate }),
                accountId: card,
            });
        };
        assert.equal((await edit(world.ana, anaCard, "2026-12-14")).status, 200);
        assert.equal((await edit(world.beto, betoCard, "2026-12-14")).status, 400);
    });
});

void test("N81 R7: sin preferencias el comportamiento es el de America/Mexico_City (R16)", async () => {
    await withTimeZoneWorld(async (world) => {
        world.clock.set("2026-12-16T00:00:00Z");
        const card = await cardFor(world, world.ana);
        const reply = await world.app.call(
            "POST",
            `${ACCOUNTS}/${card}/movimientos`,
            world.ana,
            movement({ postedDate: "2026-12-14" }),
        );
        assert.equal(reply.status, 400);
    });
});
