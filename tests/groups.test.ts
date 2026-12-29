import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { GroupRole, UserRole } from "../src/domain/enums.js";
import { errorCode, rows, withEntities } from "./support/entities-support.js";
import { joinByInvitation } from "./support/invitations.js";

const { SYSTEM_ADMIN, READER } = UserRole;

void test("crear un hogar responde 201 con el DTO y deja al creador como administrador del hogar", async () => {
    await withEntities(async (app) => {
        const ana = await app.actor();
        const reply = await app.call("POST", "/api/v1/grupohogares", ana, {
            name: "  Depa 4B ",
            description: "Roomies",
        });
        assert.equal(reply.status, 201);
        assert.deepEqual(Object.keys(reply.body).sort(), [
            "createdAt",
            "createdBy",
            "description",
            "id",
            "memberCount",
            "myRole",
            "name",
            "updatedAt",
        ]);
        assert.deepEqual([reply.body.myRole, reply.body.memberCount], [GroupRole.GROUP_ADMIN, 1]);
        assert.equal(reply.body.name, "Depa 4B");
        assert.equal(reply.body.description, "Roomies");
        assert.equal(reply.body.createdBy, ana.user.id);
        const membership = await app.repos.groupMembershipRepository.find(String(reply.body.id), ana.user.id);
        assert.equal(membership?.role, GroupRole.GROUP_ADMIN);
    });
});

void test("crear un hogar es atómico: si falla guardar la membresía no queda el hogar", async () => {
    await withEntities(async (app) => {
        const ana = await app.actor();
        const original = app.repos.groupMembershipRepository.save.bind(app.repos.groupMembershipRepository);
        app.repos.groupMembershipRepository.save = () => Promise.reject(new Error("falla inyectada"));
        const failed = await app.call("POST", "/api/v1/grupohogares", ana, { name: "Casa" });
        app.repos.groupMembershipRepository.save = original;
        assert.equal(failed.status, 500);
        assert.equal((await app.repos.groupRepository.list({ page: 1, limit: 10 })).total, 0);
    });
});

void test("crear un hogar valida el cuerpo con 400 y rechaza a Lector con 403 y sin token con 401", async () => {
    await withEntities(async (app) => {
        const ana = await app.actor();
        const lector = await app.actor(READER);
        for (const body of [{}, { name: "" }, { name: "x".repeat(201) }, { name: "Casa", extra: 1 }, { name: 5 }]) {
            const reply = await app.call("POST", "/api/v1/grupohogares", ana, body);
            assert.equal(reply.status, 400, JSON.stringify(body));
            assert.equal(errorCode(reply), "invalid_request");
        }
        assert.equal((await app.call("POST", "/api/v1/grupohogares", lector, { name: "Casa" })).status, 403);
        assert.equal((await app.call("POST", "/api/v1/grupohogares", undefined, { name: "Casa" })).status, 401);
    });
});

void test("el listado muestra al solicitante solo sus hogares, también al administrador del sistema, con paginación", async () => {
    await withEntities(async (app) => {
        const ana = await app.actor();
        const beto = await app.actor();
        const admin = await app.actor(SYSTEM_ADMIN);
        for (let index = 0; index < 3; index += 1) await app.seedGroup(ana.user);
        await app.seedGroup(beto.user);

        const mine = await app.call("GET", "/api/v1/grupohogares", ana);
        assert.equal(mine.status, 200);
        assert.deepEqual([mine.body.total, mine.body.page, mine.body.limit, mine.body.totalPages], [3, 1, 20, 1]);
        assert.equal(rows(mine.body).length, 3);
        assert.equal(mine.headers.get("cache-control"), "no-store");

        assert.equal((await app.call("GET", "/api/v1/grupohogares", admin)).body.total, 0);

        const paged = await app.call("GET", "/api/v1/grupohogares?limit=2&page=2", ana);
        assert.deepEqual([rows(paged.body).length, paged.body.totalPages, paged.body.total], [1, 2, 3]);
        const empty = await app.call("GET", "/api/v1/grupohogares", await app.actor());
        assert.deepEqual([rows(empty.body), empty.body.total, empty.body.totalPages], [[], 0, 0]);
    });
});

void test("el listado rechaza con 400 página, límite y claves desconocidas inválidos", async () => {
    await withEntities(async (app) => {
        const ana = await app.actor();
        for (const query of ["page=0", "limit=101", "limit=abc", "sort=name", "page=1&page=2"]) {
            const reply = await app.call("GET", `/api/v1/grupohogares?${query}`, ana);
            assert.equal(reply.status, 400, query);
            assert.equal(errorCode(reply), "invalid_request");
        }
    });
});

void test("leer un hogar exige pertenecer: Lector del hogar 200, ajeno 403, inexistente y no UUID 403 sin pistas", async () => {
    await withEntities(async (app) => {
        const ana = await app.actor();
        const lector = await app.actor();
        const ajeno = await app.actor();
        const admin = await app.actor(SYSTEM_ADMIN);
        const group = await app.seedGroup(ana.user, [[lector.user, GroupRole.READER]]);
        const path = `/api/v1/grupohogares/${group.id}`;

        assert.equal((await app.call("GET", path, lector)).status, 200);
        assert.equal((await app.call("GET", path, ajeno)).status, 403);
        assert.equal((await app.call("GET", `/api/v1/grupohogares/${randomUUID()}`, ajeno)).status, 403);
        assert.equal((await app.call("GET", "/api/v1/grupohogares/1", ajeno)).status, 403);
        assert.equal((await app.call("GET", path, admin)).status, 403);
        assert.equal((await app.call("GET", `/api/v1/grupohogares/${randomUUID()}`, admin)).status, 403);
        assert.equal((await app.call("GET", "/api/v1/grupohogares/1", admin)).status, 403);
        assert.equal((await app.call("GET", path)).status, 401);
    });
});

void test("editar un hogar es del administrador del hogar; exige al menos un campo y permite borrar la descripción", async () => {
    await withEntities(async (app) => {
        const ana = await app.actor();
        const beto = await app.actor();
        const lector = await app.actor();
        const group = await app.seedGroup(ana.user, [
            [beto.user, GroupRole.MEMBER],
            [lector.user, GroupRole.READER],
        ]);
        const path = `/api/v1/grupohogares/${group.id}`;

        const renamed = await app.call("PATCH", path, ana, { name: "Nuevo", description: "Hola" });
        assert.equal(renamed.status, 200);
        assert.deepEqual([renamed.body.name, renamed.body.description], ["Nuevo", "Hola"]);
        const cleared = await app.call("PATCH", path, ana, { description: null });
        assert.equal(cleared.body.description, null);
        assert.equal(cleared.body.name, "Nuevo");

        assert.equal((await app.call("PATCH", path, ana, {})).status, 400);
        assert.equal((await app.call("PATCH", path, ana, { name: "" })).status, 400);
        assert.equal((await app.call("PATCH", path, beto, { name: "X" })).status, 403);
        assert.equal((await app.call("PATCH", path, lector, { name: "X" })).status, 403);
        assert.equal((await app.call("PATCH", `/api/v1/grupohogares/${randomUUID()}`, ana, { name: "X" })).status, 403);
    });
});

void test("un Lector global no escribe aunque sea administrador de su hogar", async () => {
    await withEntities(async (app) => {
        const lectorGlobal = await app.actor(READER);
        const group = await app.seedGroup(lectorGlobal.user);
        const path = `/api/v1/grupohogares/${group.id}`;
        assert.equal((await app.call("GET", path, lectorGlobal)).status, 200);
        assert.equal((await app.call("PATCH", path, lectorGlobal, { name: "X" })).status, 403);
        assert.equal((await app.call("DELETE", path, lectorGlobal)).status, 403);
    });
});

void test("borrar un hogar responde 204 y después GET, PATCH y DELETE dan 404 y deja de listarse", async () => {
    await withEntities(async (app) => {
        const ana = await app.actor();
        const beto = await app.actor();
        const group = await app.seedGroup(ana.user, [[beto.user, GroupRole.MEMBER]]);
        const path = `/api/v1/grupohogares/${group.id}`;

        assert.equal((await app.call("DELETE", path, beto)).status, 403);
        const removed = await app.call("DELETE", path, ana);
        assert.equal(removed.status, 204);
        assert.deepEqual(removed.body, {});

        for (const method of ["GET", "PATCH", "DELETE"]) {
            const reply = await app.call(method, path, ana, method === "PATCH" ? { name: "X" } : undefined);
            assert.equal(reply.status, 404, method);
        }
        assert.equal((await app.call("GET", "/api/v1/grupohogares", ana)).body.total, 0);
        assert.equal((await app.call("GET", `${path}/miembros`, ana)).status, 404);
        const stored = await app.repos.groupRepository.findById(group.id, { includeDeleted: true });
        assert.ok(stored?.deletedAt);
    });
});

void test("un hogar con gastos o liquidaciones activos responde 409 y tras borrarlos admite el borrado", async () => {
    await withEntities(async (app) => {
        const ana = await app.actor();
        const beto = await app.actor();
        const group = await app.seedGroup(ana.user, [[beto.user, GroupRole.MEMBER]]);
        const expense = await app.seedExpense({ group, paidBy: ana.user, split: [[ana.user, 1000]] });
        const settlement = await app.seedSettlement({ group, from: beto.user, to: ana.user });
        const path = `/api/v1/grupohogares/${group.id}`;

        assert.equal((await app.call("DELETE", path, ana)).status, 409);
        assert.equal((await app.call("DELETE", `/api/v1/gastos/${expense.id}`, ana)).status, 204);
        assert.equal((await app.call("DELETE", path, ana)).status, 409);
        assert.equal((await app.call("DELETE", `/api/v1/liquidaciones/${settlement.id}`, ana)).status, 204);
        assert.equal((await app.call("DELETE", path, ana)).status, 204);
    });
});

void test("los métodos no admitidos autorizan primero y responden 405 con Allow", async () => {
    await withEntities(async (app) => {
        const ana = await app.actor();
        const group = await app.seedGroup(ana.user);
        const collection = await app.call("PUT", "/api/v1/grupohogares", ana, {});
        assert.equal(collection.status, 405);
        assert.equal(collection.headers.get("allow"), "GET, HEAD, POST");
        const item = await app.call("POST", `/api/v1/grupohogares/${group.id}`, ana, {});
        assert.equal(item.status, 405);
        assert.equal(item.headers.get("allow"), "GET, HEAD, PATCH, DELETE");
        assert.equal((await app.call("PUT", "/api/v1/grupohogares", undefined, {})).status, 401);
    });
});

void test("cada hogar lleva el rol de quien consulta, y el conteo actual; el administrador no miembro no lo ve", async () => {
    await withEntities(async (app) => {
        const ana = await app.actor();
        const beto = await app.actor();
        const lector = await app.actor();
        const carla = await app.actor();
        const admin = await app.actor(SYSTEM_ADMIN);
        const group = await app.seedGroup(ana.user, [
            [beto.user, GroupRole.MEMBER],
            [lector.user, GroupRole.READER],
        ]);
        const path = `/api/v1/grupohogares/${group.id}`;
        const summary = async (actor: typeof ana): Promise<unknown[]> => {
            const { body } = await app.call("GET", path, actor);
            return [body.myRole, body.memberCount];
        };

        assert.deepEqual(await summary(ana), [GroupRole.GROUP_ADMIN, 3]);
        assert.deepEqual(await summary(beto), [GroupRole.MEMBER, 3]);
        assert.deepEqual(await summary(lector), [GroupRole.READER, 3]);
        assert.equal((await app.call("GET", path, admin)).status, 403);

        await joinByInvitation(
            (url, body) => app.call("POST", url, ana, body),
            (url, body) => app.call("POST", url, carla, body),
            group.id,
        );
        assert.deepEqual(await summary(ana), [GroupRole.GROUP_ADMIN, 4]);
        await app.call("DELETE", `${path}/miembros/${carla.user.id}`, ana);
        const updated = await app.call("PATCH", path, ana, { name: "Otra" });
        assert.deepEqual([updated.body.myRole, updated.body.memberCount], [GroupRole.GROUP_ADMIN, 3]);
    });
});

void test("el listado obtiene roles y conteos de la página con una sola consulta de pertenencias", async () => {
    await withEntities(async (app) => {
        const ana = await app.actor();
        const beto = await app.actor();
        await app.seedGroup(ana.user);
        await app.seedGroup(ana.user, [[beto.user, GroupRole.MEMBER]]);
        await app.seedGroup(beto.user, [[ana.user, GroupRole.READER]]);
        const repository = app.repos.groupMembershipRepository;
        const original = repository.summarizeByGroups.bind(repository);
        const calls: number[] = [];
        repository.summarizeByGroups = (groupIds, userId) => {
            calls.push(groupIds.length);
            return original(groupIds, userId);
        };

        const reply = await app.call("GET", "/api/v1/grupohogares", ana);
        assert.deepEqual(
            rows(reply.body).map((group) => [group.myRole, group.memberCount]),
            [
                [GroupRole.GROUP_ADMIN, 1],
                [GroupRole.GROUP_ADMIN, 2],
                [GroupRole.READER, 2],
            ],
        );
        assert.deepEqual(calls, [3]);
    });
});
