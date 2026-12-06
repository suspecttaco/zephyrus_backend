import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { CalculateGroupBalance } from "../src/application/use-cases/calculate-group-balance.js";
import { GroupRole, UserRole } from "../src/domain/enums.js";
import type { ILoanRepository } from "../src/domain/repositories/loan-repository.js";
import { errorCode, rows, withEntities } from "./support/entities-support.js";
import type { Body, EntitiesApp } from "./support/entities-support.js";

const { MEMBER, READER } = GroupRole;

async function household(app: EntitiesApp) {
    const ana = await app.actor();
    const beto = await app.actor();
    const carla = await app.actor();
    const lector = await app.actor();
    const ajeno = await app.actor();
    const group = await app.seedGroup(ana.user, [
        [beto.user, MEMBER],
        [carla.user, MEMBER],
        [lector.user, READER],
    ]);
    const expense = await app.seedExpense({ group, paidBy: beto.user, amountInCents: 1000 });
    return { ana, beto, carla, lector, ajeno, group, expense };
}

const noLoans: ILoanRepository = {
    findById: () => Promise.resolve(null),
    findByGroup: () => Promise.resolve([]),
    search: () => Promise.resolve({ items: [], total: 0 }),
    save: () => Promise.resolve(),
};

const nets = async (app: EntitiesApp, groupId: string): Promise<Map<string, number>> => {
    const balance = new CalculateGroupBalance(
        app.repos.expenseRepository,
        app.repos.expenseParticipationRepository,
        noLoans,
    );
    return new Map((await balance.execute(groupId)).nets.map((entry) => [entry.userId, entry.net]));
};

void test("el pagador agrega participaciones hasta cubrir el monto y un exceso da 409", async () => {
    await withEntities(async (app) => {
        const { beto, carla, ana, expense } = await household(app);
        const create = (userId: string, amountInCents: number) =>
            app.call("POST", "/api/v1/participaciongastos", beto, { expenseId: expense.id, userId, amountInCents });

        const first = await create(carla.user.id, 400);
        assert.equal(first.status, 201);
        assert.deepEqual(Object.keys(first.body).sort(), ["amountInCents", "createdAt", "expenseId", "id", "userId"]);
        assert.equal((await create(ana.user.id, 700)).status, 409);
        assert.equal((await create(ana.user.id, 600)).status, 201);
        assert.equal((await create(beto.user.id, 1)).status, 409);
    });
});

void test("el remanente sin asignar se atribuye al pagador y los saldos del grupo suman cero", async () => {
    await withEntities(async (app) => {
        const { beto, carla, ana, expense, group } = await household(app);
        const body = (userId: string, amountInCents: number) => ({ expenseId: expense.id, userId, amountInCents });
        await app.call("POST", "/api/v1/participaciongastos", beto, body(carla.user.id, 300));
        await app.call("POST", "/api/v1/participaciongastos", beto, body(ana.user.id, 200));

        const net = await nets(app, group.id);
        assert.equal(net.get(carla.user.id), -300);
        assert.equal(net.get(ana.user.id), -200);
        assert.equal(net.get(beto.user.id), 500);
        assert.equal(
            [...net.values()].reduce((sum, value) => sum + value, 0),
            0,
        );
    });
});

void test("agregar una participación valida: 400 de forma, 422 no miembro o gasto inexistente, 409 duplicada", async () => {
    await withEntities(async (app) => {
        const { beto, carla, ajeno, expense } = await household(app);
        const admin = await app.actor(UserRole.HOUSEHOLD_ADMIN);
        const create = (who: typeof beto, body: Body) => app.call("POST", "/api/v1/participaciongastos", who, body);
        for (const body of [
            {},
            { expenseId: expense.id, userId: carla.user.id },
            { expenseId: expense.id, userId: carla.user.id, amountInCents: 0 },
            { expenseId: expense.id, userId: "1", amountInCents: 5 },
            { expenseId: expense.id, userId: carla.user.id, amountInCents: 5, extra: 1 },
        ]) {
            assert.equal((await create(beto, body)).status, 400, JSON.stringify(body));
        }
        const stranger = await create(beto, { expenseId: expense.id, userId: ajeno.user.id, amountInCents: 5 });
        assert.equal(stranger.status, 422);
        assert.equal(errorCode(stranger), "unprocessable_entity");
        const missing = await create(admin, { expenseId: randomUUID(), userId: carla.user.id, amountInCents: 5 });
        assert.equal(missing.status, 422);
        assert.equal(
            (await create(beto, { expenseId: randomUUID(), userId: carla.user.id, amountInCents: 5 })).status,
            403,
        );
        assert.equal(
            (await create(beto, { expenseId: expense.id, userId: carla.user.id, amountInCents: 5 })).status,
            201,
        );
        assert.equal(
            (await create(beto, { expenseId: expense.id, userId: carla.user.id, amountInCents: 5 })).status,
            409,
        );
    });
});

void test("agregar una participación a un gasto eliminado da 422", async () => {
    await withEntities(async (app) => {
        const { beto, carla, expense } = await household(app);
        assert.equal((await app.call("DELETE", `/api/v1/gastos/${expense.id}`, beto)).status, 204);
        const reply = await app.call("POST", "/api/v1/participaciongastos", beto, {
            expenseId: expense.id,
            userId: carla.user.id,
            amountInCents: 5,
        });
        assert.equal(reply.status, 422);
    });
});

void test("permisos de alta: el pagador, el propio participante o un administrador; otro miembro, Lector y ajeno no", async () => {
    await withEntities(async (app) => {
        const { ana, beto, carla, lector, ajeno, expense } = await household(app);
        const create = (who: typeof beto, userId: string) =>
            app.call("POST", "/api/v1/participaciongastos", who, { expenseId: expense.id, userId, amountInCents: 10 });

        assert.equal((await create(carla, beto.user.id)).status, 403, "un miembro ajeno al gasto no asigna a otro");
        assert.equal((await create(lector, lector.user.id)).status, 403);
        assert.equal((await create(ajeno, ajeno.user.id)).status, 403);
        assert.equal((await create(carla, carla.user.id)).status, 201, "el participante para sí");
        assert.equal((await create(ana, beto.user.id)).status, 201, "el administrador del hogar");
        assert.equal((await app.call("POST", "/api/v1/participaciongastos", undefined, {})).status, 401);
    });
});

void test("listar participaciones exige expenseId y permiso de lectura, y detalla una por id", async () => {
    await withEntities(async (app) => {
        const { beto, carla, lector, ajeno, expense, group } = await household(app);
        const share = await app.call("POST", "/api/v1/participaciongastos", beto, {
            expenseId: expense.id,
            userId: carla.user.id,
            amountInCents: 250,
        });
        const list = await app.call("GET", `/api/v1/participaciongastos?expenseId=${expense.id}`, lector);
        assert.equal(list.status, 200);
        assert.deepEqual([list.body.total, rows(list.body).length, list.body.totalPages], [1, 1, 1]);
        assert.equal((await app.call("GET", "/api/v1/participaciongastos", lector)).status, 400);
        assert.equal((await app.call("GET", "/api/v1/participaciongastos?expenseId=1", lector)).status, 400);
        assert.equal(
            (await app.call("GET", `/api/v1/participaciongastos?expenseId=${expense.id}&x=1`, lector)).status,
            400,
        );
        assert.equal((await app.call("GET", `/api/v1/participaciongastos?expenseId=${expense.id}`, ajeno)).status, 403);

        const path = `/api/v1/participaciongastos/${String(share.body.id)}`;
        const detail = await app.call("GET", path, lector);
        assert.equal(detail.status, 200);
        assert.equal(detail.body.amountInCents, 250);
        assert.equal((await app.call("GET", path, ajeno)).status, 403);
        assert.equal((await app.call("GET", `/api/v1/participaciongastos/${randomUUID()}`, ajeno)).status, 403);
        assert.equal((await app.call("GET", "/api/v1/participaciongastos/1", ajeno)).status, 403);
        const admin = await app.actor(UserRole.HOUSEHOLD_ADMIN);
        assert.equal((await app.call("GET", "/api/v1/participaciongastos/1", admin)).status, 404);
        assert.ok(group.id);
    });
});

void test("editar una participación cambia el monto sin pasar del total y respeta quién puede tocarla", async () => {
    await withEntities(async (app) => {
        const { beto, carla, lector, expense } = await household(app);
        const other = await app.call("POST", "/api/v1/participaciongastos", beto, {
            expenseId: expense.id,
            userId: beto.user.id,
            amountInCents: 300,
        });
        const mine = await app.call("POST", "/api/v1/participaciongastos", beto, {
            expenseId: expense.id,
            userId: carla.user.id,
            amountInCents: 300,
        });
        const path = `/api/v1/participaciongastos/${String(mine.body.id)}`;

        assert.equal((await app.call("PATCH", path, carla, { amountInCents: 700 })).body.amountInCents, 700);
        assert.equal((await app.call("PATCH", path, carla, { amountInCents: 701 })).status, 409);
        assert.equal((await app.call("PATCH", path, beto, { amountInCents: 500 })).status, 200);
        assert.equal((await app.call("PATCH", path, lector, { amountInCents: 1 })).status, 403);
        assert.equal(
            (
                await app.call("PATCH", `/api/v1/participaciongastos/${String(other.body.id)}`, carla, {
                    amountInCents: 1,
                })
            ).status,
            403,
        );
        for (const body of [
            {},
            { amountInCents: 0 },
            { userId: randomUUID() },
            { amountInCents: 5, expenseId: expense.id },
        ]) {
            assert.equal((await app.call("PATCH", path, beto, body)).status, 400, JSON.stringify(body));
        }
    });
});

void test("borrar una participación es lógico: 204, luego 404, y el usuario puede volver a agregarse", async () => {
    await withEntities(async (app) => {
        const { beto, carla, lector, expense } = await household(app);
        const created = await app.call("POST", "/api/v1/participaciongastos", beto, {
            expenseId: expense.id,
            userId: carla.user.id,
            amountInCents: 400,
        });
        const path = `/api/v1/participaciongastos/${String(created.body.id)}`;
        assert.equal((await app.call("DELETE", path, lector)).status, 403);
        assert.equal((await app.call("DELETE", path, carla)).status, 204);
        for (const method of ["GET", "PATCH", "DELETE"]) {
            const reply = await app.call(method, path, beto, method === "PATCH" ? { amountInCents: 1 } : undefined);
            assert.equal(reply.status, 404, method);
        }
        const again = await app.call("POST", "/api/v1/participaciongastos", beto, {
            expenseId: expense.id,
            userId: carla.user.id,
            amountInCents: 400,
        });
        assert.equal(again.status, 201);
        const stored = await app.repos.expenseParticipationRepository.findById(String(created.body.id), {
            includeDeleted: true,
        });
        assert.ok(stored?.deletedAt);
    });
});

void test("los métodos no admitidos de participaciones responden 405 con Allow tras autorizar", async () => {
    await withEntities(async (app) => {
        const { beto } = await household(app);
        const reply = await app.call("PUT", "/api/v1/participaciongastos", beto, {});
        assert.equal(reply.status, 405);
        assert.equal(reply.headers.get("allow"), "GET, HEAD, POST");
        assert.equal((await app.call("POST", `/api/v1/participaciongastos/${randomUUID()}`, beto, {})).status, 405);
        assert.equal((await app.call("PUT", "/api/v1/participaciongastos")).status, 401);
    });
});
