import { test } from "node:test";
import assert from "node:assert/strict";
import { seedCard, seedMovement } from "./support/statement-cycle-world.js";
import type { Body } from "./support/entities-support.js";
import { MAZATLAN, MEXICO_CITY, PHOENIX, withTimeZoneWorld } from "./support/time-zone-world.js";

const CUTOFFS = "/api/v1/cuentas/cortes";
const summary = (id: string): string => `/api/v1/cuentas/${id}/resumen`;
const cycles = (id: string, query = ""): string => `/api/v1/cuentas/${id}/ciclos${query}`;
const rows = (body: unknown): Body[] => body as Body[];

void test("N81 R6: /cuentas/cortes cambia de dia en la medianoche de la zona del dueno (23:59 y 00:00 en UTC-6 y UTC-7)", async () => {
    await withTimeZoneWorld(async (world) => {
        await world.setZone(world.ana, MAZATLAN);
        await world.setZone(world.beto, MEXICO_CITY);
        await seedCard(world.repos, world.ana.user.id, { cutOffDay: 15, paymentDueDays: 20 });
        await seedCard(world.repos, world.beto.user.id, { cutOffDay: 15, paymentDueDays: 20 });
        const read = async (who: typeof world.ana, iso: string) => {
            world.clock.set(iso);
            const [row] = rows((await world.app.call("GET", CUTOFFS, who)).body);
            return [row.nextCutOffDate, row.daysUntilCutOff, row.nextPaymentDueDate];
        };
        assert.deepEqual(await read(world.ana, "2026-12-15T06:59:00Z"), ["2026-12-15", 1, "2027-01-04"]);
        assert.deepEqual(await read(world.ana, "2026-12-15T07:00:00Z"), ["2026-12-15", 0, "2027-01-04"]);
        assert.deepEqual(await read(world.ana, "2026-12-16T06:59:00Z"), ["2026-12-15", 0, "2027-01-04"]);
        assert.deepEqual(await read(world.ana, "2026-12-16T07:00:00Z"), ["2027-01-15", 30, "2027-02-04"]);
        assert.deepEqual(await read(world.beto, "2026-12-15T05:59:00Z"), ["2026-12-15", 1, "2027-01-04"]);
        assert.deepEqual(await read(world.beto, "2026-12-15T06:00:00Z"), ["2026-12-15", 0, "2027-01-04"]);
        assert.deepEqual(await read(world.beto, "2026-12-16T05:59:00Z"), ["2026-12-15", 0, "2027-01-04"]);
        assert.deepEqual(await read(world.beto, "2026-12-16T06:00:00Z"), ["2027-01-15", 30, "2027-02-04"]);
    });
});

void test("N81 R6: a las 06:30Z la misma tarjeta esta a 1 dia de su corte en UTC-7 y en su dia de corte en UTC-6", async () => {
    await withTimeZoneWorld(async (world) => {
        await world.setZone(world.ana, PHOENIX);
        const mine = await seedCard(world.repos, world.ana.user.id, { cutOffDay: 15 });
        const theirs = await seedCard(world.repos, world.beto.user.id, { cutOffDay: 15 });
        world.clock.set("2026-12-15T06:30:00Z");
        const [anaRow] = rows((await world.app.call("GET", CUTOFFS, world.ana)).body);
        const [betoRow] = rows((await world.app.call("GET", CUTOFFS, world.beto)).body);
        assert.deepEqual([anaRow.accountId, anaRow.daysUntilCutOff], [mine.id, 1]);
        assert.deepEqual([betoRow.accountId, betoRow.daysUntilCutOff], [theirs.id, 0]);
    });
});

void test("N81 R6: el resumen de cuenta usa la zona del dueno para nextCutOffDate y daysUntilCutOff", async () => {
    await withTimeZoneWorld(async (world) => {
        await world.setZone(world.ana, MAZATLAN);
        const card = await seedCard(world.repos, world.ana.user.id, { cutOffDay: 15 });
        const other = await seedCard(world.repos, world.beto.user.id, { cutOffDay: 15 });
        world.clock.set("2026-12-15T06:30:00Z");
        const mine = (await world.app.call("GET", summary(card.id), world.ana)).body;
        assert.deepEqual([mine.nextCutOffDate, mine.daysUntilCutOff], ["2026-12-15", 1]);
        const theirs = (await world.app.call("GET", summary(other.id), world.beto)).body;
        assert.deepEqual([theirs.nextCutOffDate, theirs.daysUntilCutOff], ["2026-12-15", 0]);
        await world.setZone(world.ana, null);
        const reset = (await world.app.call("GET", summary(card.id), world.ana)).body;
        assert.deepEqual([reset.nextCutOffDate, reset.daysUntilCutOff], ["2026-12-15", 0]);
    });
});

void test("N81 R5, R6: una compra a las 23:30 locales del 14 (UTC-7) cae en el ciclo del 15 y su posting trae el dia 14", async () => {
    await withTimeZoneWorld(async (world) => {
        await world.setZone(world.ana, MAZATLAN);
        const card = await seedCard(world.repos, world.ana.user.id, { cutOffDay: 15 });
        const movement = await seedMovement(world.repos, {
            accountId: card.id,
            date: "2026-12-15T06:30:00.000Z",
            cents: 2_500,
        });
        world.clock.set("2026-12-15T18:00:00Z");
        const closing = await world.app.call("GET", cycles(card.id, "?cutOffDate=2026-12-15"), world.ana);
        assert.equal(closing.status, 200);
        const data = closing.body.data as Body[];
        assert.deepEqual(
            data.map((entry) => entry.id),
            [movement.id],
        );
        assert.deepEqual(data[0].posting, {
            status: "POSTED",
            paidDate: "2026-12-14",
            postedDate: "2026-12-14",
            statement: {
                cutOffDate: "2026-12-15",
                paymentDueDate: "2027-01-04",
                paidDateCutOffDate: "2026-12-15",
                shiftedToNextCycle: false,
            },
        });
        const next = await world.app.call("GET", cycles(card.id, "?cutOffDate=2027-01-15"), world.ana);
        assert.equal(next.body.total, 0);
    });
});

void test("N81 R6: la misma compra de 06:30Z para un usuario en UTC-6 ya cuenta como del dia del corte y cae en el ciclo siguiente", async () => {
    await withTimeZoneWorld(async (world) => {
        const card = await seedCard(world.repos, world.beto.user.id, { cutOffDay: 15 });
        const movement = await seedMovement(world.repos, {
            accountId: card.id,
            date: "2026-12-15T06:30:00.000Z",
            cents: 2_500,
        });
        world.clock.set("2026-12-15T18:00:00Z");
        const closing = await world.app.call("GET", cycles(card.id, "?cutOffDate=2026-12-15"), world.beto);
        assert.equal(closing.body.total, 0);
        const next = await world.app.call("GET", cycles(card.id, "?cutOffDate=2027-01-15"), world.beto);
        const data = next.body.data as Body[];
        assert.deepEqual(
            data.map((entry) => entry.id),
            [movement.id],
        );
        assert.deepEqual((data[0].posting as Body).paidDate, "2026-12-15");
    });
});

void test("N81 R6: la vista de ciclos fija el ciclo vigente con la zona del dueno en los bordes de medianoche", async () => {
    await withTimeZoneWorld(async (world) => {
        await world.setZone(world.ana, MAZATLAN);
        const card = await seedCard(world.repos, world.ana.user.id, { cutOffDay: 15 });
        const currentAt = async (iso: string) => {
            world.clock.set(iso);
            const reply = await world.app.call("GET", cycles(card.id), world.ana);
            assert.equal(reply.status, 200);
            return (reply.body.cycle as Body).cutOffDate;
        };
        assert.equal(await currentAt("2026-12-15T06:59:00Z"), "2026-12-15");
        assert.equal(await currentAt("2026-12-15T07:00:00Z"), "2027-01-15");
    });
});
