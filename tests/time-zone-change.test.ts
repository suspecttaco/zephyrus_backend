import { test } from "node:test";
import assert from "node:assert/strict";
import { seedCard, seedInstallments, seedMovement } from "./support/statement-cycle-world.js";
import type { Body } from "./support/entities-support.js";
import { MAZATLAN, MEXICO_CITY, withTimeZoneWorld } from "./support/time-zone-world.js";

const cycles = (id: string, cutOff: string): string => `/api/v1/cuentas/${id}/ciclos?cutOffDate=${cutOff}`;

void test("N81 R14: cambiar de zona a mitad de ciclo no reescribe nada persistido y las lecturas siguientes usan la zona nueva", async () => {
    await withTimeZoneWorld(async (world) => {
        const card = await seedCard(world.repos, world.ana.user.id, { cutOffDay: 15 });
        const purchase = await seedInstallments(world.repos, card, {
            total: 6,
            today: { year: 2026, month: 11, day: 20 },
        });
        const late = await seedMovement(world.repos, { accountId: card.id, date: "2026-12-15T06:30:00.000Z" });
        const early = await seedMovement(world.repos, { accountId: card.id, date: "2026-12-10T18:00:00.000Z" });
        world.clock.set("2026-12-15T18:00:00Z");

        const persisted = async () => ({
            movements: (await world.repos.movementRepository.findByAccount(card.id))
                .map((movement) => [
                    movement.id,
                    movement.date.toISOString(),
                    movement.postedDate,
                    movement.createdAt.toISOString(),
                ])
                .sort(),
            purchase: await world.repos.installmentPurchaseRepository.findById(purchase.id).then((row) => ({
                chargeDay: row?.chargeDay,
                nextChargeDate: row?.nextChargeDate,
                paidInstallments: row?.paidInstallments,
            })),
            account: (await world.repos.accountRepository.findById(card.id))?.currentBalance.amountInCents,
        });
        const before = await persisted();

        const inCycle = async (cutOff: string) =>
            ((await world.app.call("GET", cycles(card.id, cutOff), world.ana)).body.data as Body[])
                .map((row) => row.id)
                .sort();

        assert.deepEqual(await inCycle("2026-12-15"), [early.id]);
        assert.deepEqual(await inCycle("2027-01-15"), [late.id]);

        await world.setZone(world.ana, MAZATLAN);

        assert.deepEqual(await persisted(), before);
        assert.deepEqual(await inCycle("2026-12-15"), [early.id, late.id].sort());
        assert.deepEqual(await inCycle("2027-01-15"), []);

        await world.setZone(world.ana, MEXICO_CITY);
        assert.deepEqual(await persisted(), before);
        assert.deepEqual(await inCycle("2027-01-15"), [late.id]);
    });
});

void test("N81 R14: el cambio de zona no toca los eventos ni crea movimientos y solo agrega el evento de preferencias", async () => {
    await withTimeZoneWorld(async (world) => {
        const card = await seedCard(world.repos, world.ana.user.id, { cutOffDay: 15 });
        await seedMovement(world.repos, { accountId: card.id, date: "2026-12-15T06:30:00.000Z" });
        const events = async () => (await world.repos.eventRepository.readAfter(0, 100)).map((row) => row.event.type);
        const before = await events();
        await world.setZone(world.ana, MAZATLAN);
        assert.deepEqual(await events(), [...before, "user_preferences.updated"]);
        assert.equal((await world.repos.movementRepository.findByAccount(card.id)).length, 1);
    });
});

void test("N81 R14: la lectura inmediata del dia de corte cambia con la zona nueva sin esperar", async () => {
    await withTimeZoneWorld(async (world) => {
        const card = await seedCard(world.repos, world.ana.user.id, { cutOffDay: 15 });
        world.clock.set("2026-12-15T06:30:00Z");
        const cutoffs = async () =>
            (await world.app.call("GET", "/api/v1/cuentas/cortes", world.ana)).body as unknown as Body[];
        assert.equal((await cutoffs())[0].daysUntilCutOff, 0);
        await world.setZone(world.ana, MAZATLAN);
        assert.equal((await cutoffs())[0].daysUntilCutOff, 1);
        assert.equal((await cutoffs())[0].accountId, card.id);
    });
});
