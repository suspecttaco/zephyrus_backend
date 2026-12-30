import { test } from "node:test";
import assert from "node:assert/strict";
import { todayIn } from "../src/application/business-date.js";
import { addDays, civilToIso } from "../src/domain/civil-date.js";
import { Account } from "../src/domain/entities/account.js";
import { AccountType } from "../src/domain/enums.js";
import { DEFAULT_TIME_ZONE } from "../src/domain/time-zone-catalog.js";
import { realFrames } from "./support/realtime-client.js";
import { withRealtimeWorld } from "./support/realtime-world.js";

const BASE = "/compras-plazos";

void test("R12: el dueno recibe installment.created|charged|advanced|cancelled y nadie mas, ni miembros de su hogar", async () => {
    await withRealtimeWorld(async (world) => {
        const card = Account.create({
            id: crypto.randomUUID(),
            userId: world.beto.id,
            name: "Tarjeta",
            type: AccountType.CREDIT,
            creditLimitInCents: 1_000_000,
            cutOffDay: 10,
        });
        await world.repos.accountRepository.save(card);
        const owner = await world.listen(world.beto);
        const others = [await world.listen(world.ana), await world.listen(world.carla), await world.listen(world.root)];

        const created = await world.call(world.beto, "POST", BASE, {
            accountId: card.id,
            description: "Laptop",
            totalAmountInCents: 12_000,
            totalInstallments: 12,
            monthlyPaymentInCents: 1_000,
        });
        assert.equal(created.status, 201);
        const id = ((await created.json()) as { id: string }).id;
        assert.equal((await world.call(world.beto, "POST", `${BASE}/${id}/adelantar`, { count: 2 })).status, 200);
        assert.equal((await world.call(world.beto, "POST", `${BASE}/${id}/cancelar`, {})).status, 200);
        await world.quiet();

        assert.deepEqual(world.received(owner), [
            "installment.created",
            "installment.charged",
            "installment.advanced",
            "installment.cancelled",
        ]);
        assert.deepEqual(
            realFrames(owner).map((frame) => frame.data),
            [
                { purchaseId: id, accountId: card.id, paidInstallments: 0, totalInstallments: 12 },
                { purchaseId: id, accountId: card.id, paidInstallments: 1, totalInstallments: 12 },
                { purchaseId: id, accountId: card.id, paidInstallments: 1, totalInstallments: 12 },
                { purchaseId: id, accountId: card.id, paidInstallments: 1, totalInstallments: 12 },
            ],
        );
        for (const socket of others) assert.deepEqual(world.received(socket), []);
    });
});

void test("R12: un adelanto rechazado por 409 o 404 no emite ningun mensaje", async () => {
    await withRealtimeWorld(async (world) => {
        const card = Account.create({
            id: crypto.randomUUID(),
            userId: world.beto.id,
            name: "Tarjeta",
            type: AccountType.CREDIT,
            creditLimitInCents: 1_000_000,
            cutOffDay: 10,
        });
        await world.repos.accountRepository.save(card);
        const created = await world.call(world.beto, "POST", BASE, {
            accountId: card.id,
            description: "Laptop",
            totalAmountInCents: 1_000,
            totalInstallments: 1,
            monthlyPaymentInCents: 1_000,
        });
        const id = ((await created.json()) as { id: string }).id;
        await world.quiet();
        const owner = await world.listen(world.beto);
        const stranger = await world.listen(world.carla);
        assert.equal((await world.call(world.beto, "POST", `${BASE}/${id}/adelantar`, { count: 99 })).status, 409);
        assert.equal((await world.call(world.carla, "POST", `${BASE}/${id}/adelantar`, { count: 1 })).status, 404);
        await world.quiet();
        assert.deepEqual(world.received(owner), []);
        assert.deepEqual(world.received(stranger), []);
    });
});

void test("N93 R14: cambiar la fecha de asiento envia installment.rescheduled solo al dueno", async () => {
    await withRealtimeWorld(async (world) => {
        const card = Account.create({
            id: crypto.randomUUID(),
            userId: world.beto.id,
            name: "Tarjeta",
            type: AccountType.CREDIT,
            creditLimitInCents: 1_000_000,
            cutOffDay: 10,
        });
        await world.repos.accountRepository.save(card);
        const created = await world.call(world.beto, "POST", BASE, {
            accountId: card.id,
            description: "Laptop",
            totalAmountInCents: 12_000,
            totalInstallments: 12,
            monthlyPaymentInCents: 1_000,
        });
        const { id, startDate } = (await created.json()) as { id: string; startDate: string };
        await world.quiet();
        const owner = await world.listen(world.beto);
        const others = [await world.listen(world.ana), await world.listen(world.carla), await world.listen(world.root)];
        const later = civilToIso(addDays(todayIn(new Date(startDate), DEFAULT_TIME_ZONE), 3));
        const path = `${BASE}/${id}/fecha-asiento`;

        assert.equal((await world.call(world.beto, "POST", `${path}/simular`, { postedDate: later })).status, 200);
        assert.equal((await world.call(world.beto, "PUT", path, { postedDate: later })).status, 200);
        await world.quiet();

        assert.deepEqual(world.received(owner), ["installment.rescheduled"]);
        assert.deepEqual(
            realFrames(owner).map((frame) => frame.data),
            [{ purchaseId: id, accountId: card.id, paidInstallments: 0, totalInstallments: 12 }],
        );
        for (const socket of others) assert.deepEqual(world.received(socket), []);
    });
});

void test("N102 R24: editar la compra envia installment.updated solo al dueno", async () => {
    await withRealtimeWorld(async (world) => {
        const card = Account.create({
            id: crypto.randomUUID(),
            userId: world.beto.id,
            name: "Tarjeta",
            type: AccountType.CREDIT,
            creditLimitInCents: 1_000_000,
            cutOffDay: 10,
        });
        await world.repos.accountRepository.save(card);
        const created = await world.call(world.beto, "POST", BASE, {
            accountId: card.id,
            description: "Laptop",
            totalAmountInCents: 12_000,
            totalInstallments: 12,
            monthlyPaymentInCents: 1_000,
        });
        const { id } = (await created.json()) as { id: string };
        await world.quiet();
        const owner = await world.listen(world.beto);
        const others = [await world.listen(world.ana), await world.listen(world.carla), await world.listen(world.root)];
        const change = { description: "Portatil" };

        assert.equal((await world.call(world.beto, "POST", `${BASE}/${id}/simular`, change)).status, 200);
        assert.equal((await world.call(world.beto, "PATCH", `${BASE}/${id}`, change)).status, 200);
        await world.quiet();

        assert.deepEqual(world.received(owner), ["installment.updated"]);
        assert.deepEqual(
            realFrames(owner).map((frame) => frame.data),
            [{ purchaseId: id, accountId: card.id, paidInstallments: 1, totalInstallments: 12 }],
        );
        for (const socket of others) assert.deepEqual(world.received(socket), []);
    });
});
