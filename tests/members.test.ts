import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { GroupRole, UserRole } from "../src/domain/enums.js";
import { errorCode, rows, withEntities } from "./support/entities-support.js";

const { GROUP_ADMIN, MEMBER, READER } = GroupRole;

void test("listar miembros muestra rol y fecha de ingreso a cualquier miembro y 403 a ajenos", async () => {
    await withEntities(async (app) => {
        const ana = await app.actor();
        const lector = await app.actor();
        const ajeno = await app.actor();
        const group = await app.seedGroup(ana.user, [[lector.user, READER]]);
        const path = `/api/v1/grupohogares/${group.id}/miembros`;

        const reply = await app.call("GET", path, lector);
        assert.equal(reply.status, 200);
        assert.equal(rows(reply.body).length, 2);
        assert.deepEqual(Object.keys(rows(reply.body)[0]).sort(), ["joinedAt", "role", "userId"]);
        assert.deepEqual(
            rows(reply.body)
                .map((member) => member.role)
                .sort(),
            [GROUP_ADMIN, READER],
        );
        assert.equal((await app.call("GET", path, ajeno)).status, 403);
        assert.equal((await app.call("GET", path)).status, 401);
        assert.equal((await app.call("GET", `/api/v1/grupohogares/${randomUUID()}/miembros`, ajeno)).status, 403);
    });
});

void test("agregar un miembro responde 201, usa MEMBER por defecto y solo lo permite el administrador del hogar", async () => {
    await withEntities(async (app) => {
        const ana = await app.actor();
        const beto = await app.actor();
        const carla = await app.actor();
        const dani = await app.actor();
        const group = await app.seedGroup(ana.user, [[beto.user, MEMBER]]);
        const path = `/api/v1/grupohogares/${group.id}/miembros`;

        const added = await app.call("POST", path, ana, { userId: carla.user.id });
        assert.equal(added.status, 201);
        assert.deepEqual(added.body.userId, carla.user.id);
        assert.equal(added.body.role, MEMBER);
        const reader = await app.call("POST", path, ana, { userId: dani.user.id, role: READER });
        assert.equal(reader.body.role, READER);
        assert.equal((await app.call("POST", path, beto, { userId: dani.user.id })).status, 403);
    });
});

void test("agregar un miembro valida: 400 de forma, 422 usuario inexistente, 409 duplicado", async () => {
    await withEntities(async (app) => {
        const ana = await app.actor();
        const beto = await app.actor();
        const group = await app.seedGroup(ana.user, [[beto.user, MEMBER]]);
        const path = `/api/v1/grupohogares/${group.id}/miembros`;

        for (const body of [
            {},
            { userId: "1" },
            { userId: beto.user.id, role: "BOSS" },
            { userId: beto.user.id, x: 1 },
        ]) {
            assert.equal((await app.call("POST", path, ana, body)).status, 400, JSON.stringify(body));
        }
        const missing = await app.call("POST", path, ana, { userId: randomUUID() });
        assert.equal(missing.status, 422);
        assert.equal(errorCode(missing), "unprocessable_entity");
        assert.equal((await app.call("POST", path, ana, { userId: beto.user.id })).status, 409);
    });
});

void test("agregar un miembro a un hogar eliminado da 422 y a uno inexistente 404 para el administrador global", async () => {
    await withEntities(async (app) => {
        const ana = await app.actor();
        const beto = await app.actor();
        const admin = await app.actor(UserRole.HOUSEHOLD_ADMIN);
        const group = await app.seedGroup(ana.user);
        await app.repos.groupRepository.softDelete(group.id, new Date());
        assert.equal(
            (await app.call("POST", `/api/v1/grupohogares/${group.id}/miembros`, ana, { userId: beto.user.id })).status,
            422,
        );
        const unknown = `/api/v1/grupohogares/${randomUUID()}/miembros`;
        assert.equal((await app.call("POST", unknown, admin, { userId: beto.user.id })).status, 404);
    });
});

void test("cambiar el rol de un miembro responde 200 y rechaza degradar o quitar al último administrador", async () => {
    await withEntities(async (app) => {
        const ana = await app.actor();
        const beto = await app.actor();
        const group = await app.seedGroup(ana.user, [[beto.user, MEMBER]]);
        const base = `/api/v1/grupohogares/${group.id}/miembros`;

        const promoted = await app.call("PATCH", `${base}/${beto.user.id}`, ana, { role: GROUP_ADMIN });
        assert.equal(promoted.status, 200);
        assert.equal(promoted.body.role, GROUP_ADMIN);
        assert.equal((await app.call("PATCH", `${base}/${ana.user.id}`, beto, { role: READER })).status, 200);

        assert.equal((await app.call("PATCH", `${base}/${beto.user.id}`, beto, { role: MEMBER })).status, 409);
        assert.equal((await app.call("DELETE", `${base}/${beto.user.id}`, beto)).status, 409);
        assert.equal((await app.call("PATCH", `${base}/${beto.user.id}`, beto, { role: "BOSS" })).status, 400);
        assert.equal((await app.call("PATCH", `${base}/${randomUUID()}`, beto, { role: MEMBER })).status, 404);
        assert.equal((await app.call("PATCH", `${base}/1`, beto, { role: MEMBER })).status, 404);
    });
});

void test("un miembro puede abandonar el hogar y después ya no lo ve", async () => {
    await withEntities(async (app) => {
        const ana = await app.actor();
        const beto = await app.actor();
        const group = await app.seedGroup(ana.user, [[beto.user, READER]]);
        const base = `/api/v1/grupohogares/${group.id}`;

        assert.equal((await app.call("DELETE", `${base}/miembros/${ana.user.id}`, beto)).status, 403);
        assert.equal((await app.call("DELETE", `${base}/miembros/${beto.user.id}`, beto)).status, 204);
        assert.equal((await app.call("GET", base, beto)).status, 403);
        assert.equal((await app.call("DELETE", `${base}/miembros/${beto.user.id}`, ana)).status, 404);
    });
});

void test("quitar a un miembro con gastos pagados, participaciones o liquidaciones activos responde 409", async () => {
    await withEntities(async (app) => {
        const ana = await app.actor();
        const beto = await app.actor();
        const carla = await app.actor();
        const dani = await app.actor();
        const group = await app.seedGroup(ana.user, [
            [beto.user, MEMBER],
            [carla.user, MEMBER],
            [dani.user, MEMBER],
        ]);
        const base = `/api/v1/grupohogares/${group.id}/miembros`;
        const expense = await app.seedExpense({ group, paidBy: beto.user, split: [[carla.user, 400]] });
        const settlement = await app.seedSettlement({ group, from: carla.user, to: dani.user });

        assert.equal((await app.call("DELETE", `${base}/${beto.user.id}`, ana)).status, 409);
        assert.equal((await app.call("DELETE", `${base}/${carla.user.id}`, ana)).status, 409);
        assert.equal((await app.call("DELETE", `${base}/${dani.user.id}`, ana)).status, 409);

        assert.equal((await app.call("DELETE", `/api/v1/gastos/${expense.id}`, ana)).status, 204);
        assert.equal((await app.call("DELETE", `${base}/${beto.user.id}`, ana)).status, 204);
        assert.equal((await app.call("DELETE", `${base}/${carla.user.id}`, ana)).status, 409);
        assert.equal((await app.call("DELETE", `/api/v1/liquidacionpagos/${settlement.id}`, ana)).status, 204);
        assert.equal((await app.call("DELETE", `${base}/${carla.user.id}`, ana)).status, 204);
        assert.equal((await app.call("DELETE", `${base}/${dani.user.id}`, ana)).status, 204);
    });
});

void test("los métodos no admitidos de miembros autorizan primero y responden 405 con Allow", async () => {
    await withEntities(async (app) => {
        const ana = await app.actor();
        const group = await app.seedGroup(ana.user);
        const collection = await app.call("DELETE", `/api/v1/grupohogares/${group.id}/miembros`, ana);
        assert.equal(collection.status, 405);
        assert.equal(collection.headers.get("allow"), "GET, HEAD, POST");
        const item = await app.call("GET", `/api/v1/grupohogares/${group.id}/miembros/${ana.user.id}`, ana);
        assert.equal(item.status, 405);
        assert.equal(item.headers.get("allow"), "PATCH, DELETE");
    });
});
