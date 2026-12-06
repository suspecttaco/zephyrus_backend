import { test } from "node:test";
import assert from "node:assert/strict";
import { SettlementStatus } from "../src/domain/enums.js";
import { withEntities } from "./support/entities-support.js";
import { PREFIXES, settlementWorld } from "./support/settlement-http.js";

const { NOTIFIED, PAID_UNDER_REVIEW, VERIFIED_SETTLED } = SettlementStatus;

void test("R9: la misma transicion dos veces a la vez da un 200 y un 409 y una sola entrada", async () => {
    await withEntities(async (app) => {
        const world = await settlementWorld(app);
        const id = await world.create();
        const replies = await Promise.all([
            world.patch(world.carla, id, NOTIFIED),
            world.patch(world.ana, id, NOTIFIED),
        ]);
        assert.deepEqual(replies.map((reply) => reply.status).sort(), [200, 409]);
        assert.equal((await world.history(id)).length, 2);
    });
});

void test("R9: varias transiciones iguales simultaneas aplican exactamente una", async () => {
    await withEntities(async (app) => {
        const world = await settlementWorld(app);
        const id = await world.create();
        const replies = await Promise.all(
            Array.from({ length: 6 }, (_, index) =>
                index % 2 === 0
                    ? world.patch(world.carla, id, NOTIFIED)
                    : app.call("PATCH", `${PREFIXES[1]}/${id}`, world.ana, { estado: "NOTIFIED" }),
            ),
        );
        assert.equal(replies.filter((reply) => reply.status === 200).length, 1);
        assert.equal(replies.filter((reply) => reply.status === 409).length, 5);
    });
});

void test("R9: dos verificaciones de liquidaciones distintas sobre una deuda de 60 dan un 200 y un 409", async () => {
    await withEntities(async (app) => {
        const world = await settlementWorld(app, 60);
        const first = await world.create(40);
        const second = await world.create(40);
        await world.advance(first, PAID_UNDER_REVIEW);
        await world.advance(second, PAID_UNDER_REVIEW);
        const replies = await Promise.all([
            world.patch(world.carla, first, VERIFIED_SETTLED),
            world.patch(world.carla, second, VERIFIED_SETTLED),
        ]);
        assert.deepEqual(replies.map((reply) => reply.status).sort(), [200, 409]);
        assert.deepEqual(await world.balance(), [20]);
    });
});

void test("R9: una verificacion y un gasto del mismo hogar a la vez terminan sin interbloqueo", async () => {
    await withEntities(async (app) => {
        const world = await settlementWorld(app, 100);
        const id = await world.create(30);
        await world.advance(id, PAID_UNDER_REVIEW);
        const expense = app.call("POST", "/api/v1/gastos", world.carla, {
            groupId: world.group.id,
            categoryId: await app.firstCategoryId(),
            description: "Otra compra",
            amountInCents: 100,
            split: [
                { userId: world.carla.user.id, amountInCents: 50 },
                { userId: world.beto.user.id, amountInCents: 50 },
            ],
        });
        const replies = await Promise.all([world.patch(world.carla, id, VERIFIED_SETTLED), expense]);
        assert.deepEqual(
            replies.map((reply) => reply.status),
            [200, 201],
        );
        assert.deepEqual(await world.balance(), [120]);
    });
});

void test("R9: si falla el append del historial tras el saldo y el guardado, la API responde error y nada cambia", async () => {
    let failNext = false;
    await withEntities(
        async (app) => {
            const world = await settlementWorld(app);
            const id = await world.create(40);
            await world.advance(id, PAID_UNDER_REVIEW);
            const before = JSON.stringify([(await world.get(id)).body, await world.history(id), await world.balance()]);
            failNext = true;
            const reply = await world.patch(world.carla, id, VERIFIED_SETTLED);
            assert.equal(reply.status, 500);
            const after = JSON.stringify([(await world.get(id)).body, await world.history(id), await world.balance()]);
            assert.equal(after, before);
            failNext = false;
            assert.equal((await world.patch(world.carla, id, VERIFIED_SETTLED)).status, 200);
            assert.deepEqual(await world.balance(), [60]);
        },
        (repos) => ({
            settlementHistoryRepository: {
                append: (entry) =>
                    failNext
                        ? Promise.reject(new Error("fallo inyectado"))
                        : repos.settlementHistoryRepository.append(entry),
                findBySettlement: (id) => repos.settlementHistoryRepository.findBySettlement(id),
                findById: (id) => repos.settlementHistoryRepository.findById(id),
                findCreatedBetween: (after, before) =>
                    repos.settlementHistoryRepository.findCreatedBetween(after, before),
            },
        }),
    );
});
