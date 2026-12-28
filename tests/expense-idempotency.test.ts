import { GroupMembership } from "../src/domain/entities/group-membership.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { DomainEventBus } from "../src/application/domain-event-bus.js";
import { GroupRole, UserRole } from "../src/domain/enums.js";
import { rows, withEntities } from "./support/entities-support.js";
import type { Actor, Body, EntitiesApp, Reply } from "./support/entities-support.js";

const REPARTIR = "/api/v1/gastos/repartir";
const KEY = "clave-gasto-0001";

async function household(app: EntitiesApp) {
    const ana = await app.actor();
    const beto = await app.actor();
    const group = await app.seedGroup(ana.user, [[beto.user, GroupRole.MEMBER]]);
    const categoryId = await app.firstCategoryId();
    const body = (overrides: Body = {}): Body => ({
        groupId: group.id,
        categoryId,
        description: "Cena",
        amountInCents: 101,
        splitType: "equal",
        participants: [{ userId: ana.user.id }, { userId: beto.user.id }],
        ...overrides,
    });
    const send = (who: Actor, payload: Body = body(), key: string = KEY, path: string = REPARTIR) =>
        app.call("POST", path, who, payload, { "Idempotency-Key": key });
    const list = async () => rows((await app.call("GET", `/api/v1/gastos?grupo=${group.id}`, ana)).body);
    return { ana, beto, group, body, send, list };
}

const replayed = (reply: Reply) => reply.headers.get("idempotent-replayed");

void test("R10 y R11: la repetición responde 200 con el mismo gasto, sin folio, saldo ni evento nuevos", async () => {
    const eventBus = new DomainEventBus();
    let events = 0;
    eventBus.subscribe({
        handle: () => {
            events += 1;
        },
    });
    await withEntities(
        async (app) => {
            const { ana, group, body, send, list } = await household(app);
            const first = await send(ana);
            assert.equal(first.status, 201);
            assert.equal(replayed(first), null);
            const eventsAfterFirst = events;
            const balances = await app.repos.crossBalanceRepository.findByGroup(group.id);

            const shuffled = Object.fromEntries(Object.entries(body()).reverse());
            for (const reply of [await send(ana), await send(ana, shuffled, KEY)]) {
                assert.equal(reply.status, 200);
                assert.equal(replayed(reply), "true");
                assert.deepEqual(reply.body, first.body);
            }
            assert.equal((await list()).length, 1);
            assert.deepEqual(await app.repos.crossBalanceRepository.findByGroup(group.id), balances);
            assert.equal(events, eventsAfterFirst);

            await app.call("PATCH", `/api/v1/gastos/${String(first.body.id)}`, ana, { description: "Comida" });
            assert.equal((await send(ana)).body.description, "Comida");
        },
        { eventBus },
    );
});

void test("R11: la repetición responde aunque un participante haya salido y exige seguir siendo miembro", async () => {
    await withEntities(async (app) => {
        const { ana, beto, group, send } = await household(app);
        const first = await send(ana);
        await app.repos.groupMembershipRepository.remove(group.id, beto.user.id);
        assert.equal((await send(ana)).status, 200);
        assert.equal((await send(ana)).body.id, first.body.id);
        await app.repos.groupMembershipRepository.remove(group.id, ana.user.id);
        const lost = await send(ana);
        assert.equal(lost.status, 403);
        assert.equal(lost.body.id, undefined);
    });
});

void test("R12: otro cuerpo, incluido el orden de participantes, o un gasto eliminado responden 409", async () => {
    await withEntities(async (app) => {
        const { ana, beto, body, send, list } = await household(app);
        const first = await send(ana);
        const reordered = body({ participants: [{ userId: beto.user.id }, { userId: ana.user.id }] });
        for (const payload of [body({ amountInCents: 102 }), body({ paidBy: ana.user.id }), reordered]) {
            const conflict = await send(ana, payload);
            assert.equal(conflict.status, 409);
            assert.equal((conflict.body.error as Body).code, "conflict");
        }
        assert.equal((await list()).length, 1);
        await app.call("DELETE", `/api/v1/gastos/${String(first.body.id)}`, ana);
        assert.equal((await send(ana)).status, 409);
        assert.equal((await list()).length, 0);
    });
});

void test("R12 y R14: la clave es por usuario y sin cabecera dos envíos son dos gastos", async () => {
    await withEntities(async (app) => {
        const { ana, beto, body, send, list } = await household(app);
        const mine = await send(ana);
        const theirs = await send(beto);
        assert.equal(theirs.status, 201);
        assert.notEqual(theirs.body.id, mine.body.id);
        await app.call("POST", REPARTIR, ana, body());
        await app.call("POST", REPARTIR, ana, body());
        assert.equal((await list()).length, 4);
    });
});

void test("R10: una clave inválida responde 400 con details y un alta fallida no la consume", async () => {
    await withEntities(async (app) => {
        const { ana, body, send, list } = await household(app);
        for (const key of ["corta", "con espacios", "x".repeat(65)]) {
            const reply = await send(ana, body(), key);
            assert.equal(reply.status, 400);
            assert.deepEqual((reply.body.error as Body).details, [
                { field: "Idempotency-Key", message: "The value is invalid." },
            ]);
        }
        assert.equal((await send(ana, body({ amountInCents: 1 }))).status, 422);
        assert.equal((await send(ana)).status, 201);
        assert.equal((await list()).length, 1);
    });
});

void test("R11: dos envíos concurrentes con la misma clave crean un solo gasto", async () => {
    await withEntities(async (app) => {
        const { ana, beto, group, send, list } = await household(app);
        const replies = await Promise.all([send(ana), send(ana), send(ana)]);
        assert.deepEqual(replies.map((reply) => reply.status).sort(), [200, 200, 201]);
        assert.equal(new Set(replies.map((reply) => reply.body.folio)).size, 1);
        assert.equal((await list()).length, 1);
        const balances = await app.repos.crossBalanceRepository.findByGroup(group.id);
        // El signo guardado depende del orden de los UUID; la deuda resultante no.
        assert.deepEqual(
            balances.map((row) => {
                const debt = row.debt();
                return [debt?.debtorId, debt?.creditorId, debt?.amount.amountInCents];
            }),
            [[beto.user.id, ana.user.id, 50]],
        );
    });
});

void test("R14: dar de baja a quien registró con clave borra solo sus solicitudes", async () => {
    await withEntities(async (app) => {
        const { ana, beto, group, body, send, list } = await household(app);
        const admin = await app.actor(UserRole.SYSTEM_ADMIN);
        const root = await app.actor(UserRole.SYSTEM_ADMIN);
        await app.repos.groupMembershipRepository.save(
            new GroupMembership({ groupId: group.id, userId: admin.user.id, role: GroupRole.GROUP_ADMIN }),
        );
        assert.equal((await send(admin, body({ paidBy: ana.user.id }))).status, 201);
        assert.equal((await send(beto)).status, 201);

        const removed = await app.call("DELETE", `/api/v1/usuarios/${admin.user.id}`, root);

        assert.equal(removed.status, 204, JSON.stringify(removed.body));
        assert.equal(await app.repos.expenseRequestRepository.find(admin.user.id, KEY), null);
        assert.ok(await app.repos.expenseRequestRepository.find(beto.user.id, KEY));
        assert.equal((await list()).length, 2);
    });
});

void test("R12: la misma clave con otra fecha, o enviando date donde antes no iba, responde 409", async () => {
    await withEntities(async (app) => {
        const { ana, body, send, list } = await household(app);
        const date = "2026-11-01T10:00:00.000Z";
        await send(ana, body({ date }));
        assert.equal((await send(ana, body({ date }))).status, 200);
        assert.equal((await send(ana, body({ date: "2026-11-02T10:00:00.000Z" }))).status, 409);
        assert.equal((await send(ana, body())).status, 409);
        assert.equal((await list()).length, 1);
    });
});

void test("R10: el rollback en memoria deshace la solicitud guardada", async () => {
    await withEntities(async (app) => {
        const { expenseRequestRepository: requests, unitOfWork } = app.repos;
        const request = { userId: randomUUID(), key: KEY, fingerprint: "x", expenseId: randomUUID() };
        await assert.rejects(
            unitOfWork.run(async () => {
                await requests.save({ ...request, createdAt: new Date() });
                throw new Error("falla inyectada");
            }),
            /falla inyectada/,
        );
        assert.equal(await requests.find(request.userId, KEY), null);
    });
});
