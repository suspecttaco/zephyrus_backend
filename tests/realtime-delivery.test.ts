import { test } from "node:test";
import { ChargeNextInstallment } from "./support/charge-next-installment.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { AdvanceInstallments } from "../src/application/use-cases/advance-installments.js";
import { CreateInstallmentPurchase } from "../src/application/use-cases/create-installment-purchase.js";
import { GroupMembership } from "../src/domain/entities/group-membership.js";
import { AccountType, GroupRole } from "../src/domain/enums.js";

import { WsConnection } from "../src/presentation/realtime/ws-connection.js";
import type { WsLike } from "../src/presentation/realtime/ws-connection.js";
import { seedAccount } from "./helpers.js";
import { realFrames } from "./support/realtime-client.js";
import { withRealtimeWorld } from "./support/realtime-world.js";
import type { RealtimeWorld } from "./support/realtime-world.js";
import { joinByInvitation } from "./support/invitations.js";

async function createExpense(world: RealtimeWorld, overrides: Record<string, unknown> = {}) {
    const response = await world.call(world.ana, "POST", "/gastos", {
        groupId: world.groupId,
        categoryId: world.categoryId,
        description: "Super",
        amountInCents: 1000,
        split: [
            { userId: world.ana.id, amountInCents: 600 },
            { userId: world.beto.id, amountInCents: 400 },
        ],
        ...overrides,
    });
    const body = (await response.json()) as { id: string };
    return { status: response.status, id: body.id };
}

async function listenAll(world: RealtimeWorld) {
    return {
        ana: await world.listen(world.ana),
        beto: await world.listen(world.beto),
        carla: await world.listen(world.carla),
        root: await world.listen(world.root),
    };
}

void test("un gasto nuevo llega a los dos miembros conectados y a nadie mas", async () => {
    await withRealtimeWorld(async (world) => {
        const { ana, beto, carla, root } = await listenAll(world);

        const created = await createExpense(world);
        await world.quiet();

        assert.equal(created.status, 201);
        for (const socket of [ana, beto]) {
            assert.deepEqual(world.received(socket), ["expense.created", "balance.changed"]);
            const [message] = realFrames(socket);
            assert.deepEqual(message.data, {
                expenseId: created.id,
                categoryId: world.categoryId,
                amountInCents: 1000,
                paidBy: world.ana.id,
                participantCount: 2,
            });
            assert.equal(message.groupId, world.groupId);
        }
        assert.deepEqual(world.received(carla), []);
        assert.deepEqual(world.received(root), []);
    });
});

void test("editar y borrar un gasto emite un unico balance.changed con su causa", async () => {
    await withRealtimeWorld(async (world) => {
        const { beto, carla } = await listenAll(world);
        const { id } = await createExpense(world);
        await world.quiet();

        const patched = await world.call(world.ana, "PATCH", `/gastos/${id}`, { description: "Super 2" });
        assert.equal(patched.status, 200);
        const removed = await world.call(world.ana, "DELETE", `/gastos/${id}`);
        assert.equal(removed.status, 204);
        await world.quiet();

        assert.deepEqual(
            realFrames(beto)
                .slice(2)
                .map((frame) => [frame.type, frame.data]),
            [
                ["balance.changed", { cause: "expense.updated" }],
                ["balance.changed", { cause: "expense.deleted" }],
            ],
        );
        assert.deepEqual(world.received(carla), []);
    });
});

void test("editar, crear y borrar una participacion emite balance.changed por cada causa", async () => {
    await withRealtimeWorld(async (world) => {
        await world.repos.groupMembershipRepository.save(
            new GroupMembership({ groupId: world.groupId, userId: world.carla.id, role: GroupRole.MEMBER }),
        );
        const { id } = await createExpense(world);
        const shares = await world.repos.expenseParticipationRepository.findByExpense(id);
        const betoShare = shares.find((share) => share.userId === world.beto.id);
        assert.ok(betoShare);
        const ana = await world.listen(world.ana);
        const root = await world.listen(world.root);

        const updated = await world.call(world.ana, "PATCH", `/participaciongastos/${betoShare.id}`, {
            amountInCents: 300,
        });
        assert.equal(updated.status, 200);
        const created = await world.call(world.ana, "POST", "/participaciongastos", {
            expenseId: id,
            userId: world.carla.id,
            amountInCents: 100,
        });
        assert.equal(created.status, 201);
        const participationId = ((await created.json()) as { id: string }).id;
        const removed = await world.call(world.ana, "DELETE", `/participaciongastos/${participationId}`);
        assert.equal(removed.status, 204);
        await world.quiet();

        assert.deepEqual(
            realFrames(ana).map((frame) => frame.data),
            [
                { cause: "participation.updated" },
                { cause: "participation.created" },
                { cause: "participation.deleted" },
            ],
        );
        assert.deepEqual(world.received(root), []);
    });
});

void test("saldar una deuda emite balance.changed con causa settlement.settled", async () => {
    await withRealtimeWorld(async (world) => {
        await createExpense(world);
        const beto = await world.listen(world.beto);
        const carla = await world.listen(world.carla);

        const response = await world.call(world.beto, "POST", "/liquidaciones/saldar", {
            groupId: world.groupId,
            fromUserId: world.beto.id,
            toUserId: world.ana.id,
            amountInCents: 400,
        });
        assert.equal(response.status, 201);
        await world.quiet();

        assert.deepEqual(
            realFrames(beto).map((frame) => [frame.type, frame.data]),
            [["balance.changed", { cause: "settlement.settled" }]],
        );
        assert.deepEqual(world.received(carla), []);
    });
});

void test("un miembro retirado deja de recibir sin reconectar y uno agregado despues recibe", async () => {
    await withRealtimeWorld(async (world) => {
        const { ana, beto, carla } = await listenAll(world);

        const removed = await world.call(
            world.ana,
            "DELETE",
            `/grupohogares/${world.groupId}/miembros/${world.beto.id}`,
        );
        assert.equal(removed.status, 204);
        await joinByInvitation(
            (path, body) => world.call(world.ana, "POST", path, body),
            (path, body) => world.call(world.carla, "POST", path, body),
            world.groupId,
            "MEMBER",
            "",
        );
        const created = await createExpense(world, {
            split: [
                { userId: world.ana.id, amountInCents: 600 },
                { userId: world.carla.id, amountInCents: 400 },
            ],
        });
        await world.quiet();

        assert.equal(created.status, 201);
        assert.deepEqual(world.received(ana), ["expense.created", "balance.changed"]);
        assert.deepEqual(world.received(carla), ["expense.created", "balance.changed"]);
        assert.deepEqual(world.received(beto), []);
        assert.equal(beto.ws.readyState, 1);
    });
});

void test("un presupuesto superado avisa solo al cruzar el limite, no al igualarlo ni despues", async () => {
    await withRealtimeWorld(async (world) => {
        const budget = await world.call(world.ana, "POST", "/presupuestos", {
            groupId: world.groupId,
            categoryId: world.categoryId,
            limitAmountInCents: 1000,
            periodStart: "2026-11-01T06:00:00.000Z",
            periodEnd: "2026-12-01T06:00:00.000Z",
        });
        assert.equal(budget.status, 201);
        const budgetId = ((await budget.json()) as { id: string }).id;
        const { beto, carla, root } = await listenAll(world);
        const inPeriod = { date: "2026-11-15T12:00:00.000Z" };
        const solo = (cents: number) => ({
            amountInCents: cents,
            split: [{ userId: world.ana.id, amountInCents: cents }],
        });
        const exceeded = () => realFrames(beto).filter((frame) => frame.type === "budget.exceeded");

        await createExpense(world, { ...solo(600), ...inPeriod });
        await createExpense(world, { ...solo(400), ...inPeriod });
        await world.quiet();
        assert.equal(exceeded().length, 0);

        await createExpense(world, { ...solo(1), ...inPeriod });
        await world.quiet();
        assert.equal(exceeded().length, 1);
        assert.deepEqual(exceeded()[0].data, {
            budgetId,
            categoryId: world.categoryId,
            categoryName: "Alimentos",
            limitAmountInCents: 1000,
            spentAmountInCents: 1001,
        });

        await createExpense(world, { ...solo(50), ...inPeriod });
        await createExpense(world, { ...solo(5000), ...inPeriod, categoryId: world.otherCategoryId });
        await createExpense(world, { ...solo(5000), date: "2026-12-05T12:00:00.000Z" });
        await world.quiet();
        assert.equal(exceeded().length, 1);
        assert.deepEqual(world.received(carla), []);
        assert.deepEqual(world.received(root), []);
    });
});

void test("editar un gasto hacia abajo no avisa y editarlo por encima del limite si", async () => {
    await withRealtimeWorld(async (world) => {
        await world.call(world.ana, "POST", "/presupuestos", {
            groupId: world.groupId,
            categoryId: world.categoryId,
            limitAmountInCents: 1000,
            periodStart: "2026-11-01T06:00:00.000Z",
            periodEnd: "2026-12-01T06:00:00.000Z",
        });
        const beto = await world.listen(world.beto);
        const date = "2026-11-15T12:00:00.000Z";
        const { id } = await createExpense(world, {
            date,
            amountInCents: 900,
            split: [{ userId: world.ana.id, amountInCents: 900 }],
        });

        const down = await world.call(world.ana, "PATCH", `/gastos/${id}`, {
            amountInCents: 100,
            split: [{ userId: world.ana.id, amountInCents: 100 }],
        });
        assert.equal(down.status, 200);
        await world.quiet();
        assert.equal(world.received(beto).filter((type) => type === "budget.exceeded").length, 0);

        const up = await world.call(world.ana, "PATCH", `/gastos/${id}`, {
            amountInCents: 1500,
            split: [{ userId: world.ana.id, amountInCents: 1500 }],
        });
        assert.equal(up.status, 200);
        await world.quiet();
        assert.equal(world.received(beto).filter((type) => type === "budget.exceeded").length, 1);
    });
});

void test("las parcialidades llegan solo al dueno de la cuenta, incluida la cancelacion por HTTP", async () => {
    await withRealtimeWorld(async (world) => {
        const account = await seedAccount(world.repos, {
            userId: world.beto.id,
            name: "Tarjeta",
            type: AccountType.CREDIT,
            creditLimitInCents: 1_000_000,
            cutOffDay: 5,
            paymentDueDays: 20,
        });
        const owner = await world.listen(world.beto);
        const others = [await world.listen(world.ana), await world.listen(world.carla), await world.listen(world.root)];
        const kit = [
            world.repos.installmentPurchaseRepository,
            world.repos.movementRepository,
            world.repos.accountRepository,
            world.repos.unitOfWork,
            world.recorder,
            // El ciclo depende de la fecha: con el reloj real el test fallaba el dia de corte (5).
            () => new Date("2026-03-10T18:00:00Z"),
        ] as const;
        const context = { ownerUserId: world.beto.id };

        const purchase = await new CreateInstallmentPurchase(
            world.repos.installmentPurchaseRepository,
            world.repos.unitOfWork,
            world.recorder,
            world.repos.accountRepository,
            kit[5],
        ).execute({
            accountId: account.id,
            description: "Laptop",
            totalAmountInCents: 120_000,
            totalInstallments: 12,
            monthlyPaymentInCents: 10_000,
            context,
        });
        await new ChargeNextInstallment(...kit).execute({ purchaseId: purchase.id, context });
        await new AdvanceInstallments(...kit).execute({ purchaseId: purchase.id, count: 2, context });
        const cancelled = await world.call(world.beto, "POST", `/compras-plazos/${purchase.id}/cancelar`);
        assert.equal(cancelled.status, 200);
        await world.quiet();

        assert.deepEqual(world.received(owner), [
            "installment.created",
            "installment.charged",
            "installment.advanced",
            "installment.cancelled",
        ]);
        assert.deepEqual(realFrames(owner)[1].data, {
            purchaseId: purchase.id,
            accountId: account.id,
            paidInstallments: 1,
            totalInstallments: 12,
        });
        for (const socket of others) assert.deepEqual(world.received(socket), []);
    });
});

void test("una conexion que se cierra durante la entrega no afecta a las demas ni a la respuesta HTTP", async () => {
    await withRealtimeWorld(async (world) => {
        const ana = await world.listen(world.ana);
        const beto = await world.listen(world.beto);
        beto.ws.terminate();

        const created = await createExpense(world);
        await world.quiet();

        assert.equal(created.status, 201);
        assert.deepEqual(world.received(ana), ["expense.created", "balance.changed"]);
    });
});

function stubSocket(overrides: Partial<WsLike>): WsLike & { sent: string[]; closed: [number, string][] } {
    const sent: string[] = [];
    const closed: [number, string][] = [];
    return {
        readyState: 1,
        bufferedAmount: 0,
        send: (payload) => {
            sent.push(payload);
        },
        close: (code, reason) => {
            closed.push([code, reason]);
        },
        terminate: () => undefined,
        sent,
        closed,
        ...overrides,
    };
}

void test("un cliente lento se cierra con 1013 y recibe nada mas; una conexion cerrandose se omite", () => {
    const slow = stubSocket({ bufferedAmount: 2048 });
    const connection = new WsConnection(randomUUID(), "t", slow, 1024);
    assert.equal(connection.send("a"), "skipped");
    assert.deepEqual(slow.closed, [[1013, "client too slow"]]);
    assert.deepEqual(slow.sent, []);

    const closing = stubSocket({ readyState: 2 });
    assert.equal(new WsConnection(randomUUID(), "t", closing, 1024).send("a"), "skipped");
    assert.deepEqual(closing.sent, []);

    const dead = stubSocket({ readyState: 3 });
    assert.equal(new WsConnection(randomUUID(), "t", dead, 1024).send("a"), "closed");

    const healthy = stubSocket({ bufferedAmount: 1024 });
    assert.equal(new WsConnection(randomUUID(), "t", healthy, 1024).send("a"), "sent");
    assert.deepEqual(healthy.sent, ["a"]);
});

void test("un envio que falla termina la conexion sin lanzar", () => {
    let terminated = false;
    const failing = stubSocket({
        send: (_payload, callback) => {
            callback(new Error("write failed"));
        },
        terminate: () => {
            terminated = true;
        },
    });

    assert.equal(new WsConnection(randomUUID(), "t", failing, 1024).send("a"), "sent");
    assert.equal(terminated, true);
});

void test("un gasto en un grupo sin clientes conectados responde igual y no deja estado en el canal", async () => {
    await withRealtimeWorld(async (world) => {
        const created = await createExpense(world);

        assert.equal(created.status, 201);
        assert.equal(world.app.realtime.hub.size(), 0);
        const stored = await world.call(world.ana, "GET", `/gastos/${created.id}`);
        assert.equal(stored.status, 200);
    });
});
