import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { GroupMembership } from "../src/domain/entities/group-membership.js";
import { GroupRole, UserRole } from "../src/domain/enums.js";
import { errorCode, rows, withEntities } from "./support/entities-support.js";
import type { Actor, Body, EntitiesApp } from "./support/entities-support.js";

const { MEMBER, READER, GROUP_ADMIN } = GroupRole;

async function household(app: EntitiesApp) {
    const ana = await app.actor();
    const beto = await app.actor();
    const lector = await app.actor();
    const ajeno = await app.actor();
    const group = await app.seedGroup(ana.user, [
        [beto.user, MEMBER],
        [lector.user, READER],
    ]);
    const categoryId = await app.firstCategoryId();
    const expenseBody = (overrides: Body = {}): Body => ({
        groupId: group.id,
        categoryId,
        description: "Súper",
        amountInCents: 1000,
        split: [
            { userId: ana.user.id, amountInCents: 600 },
            { userId: beto.user.id, amountInCents: 400 },
        ],
        ...overrides,
    });
    return { ana, beto, lector, ajeno, group, categoryId, expenseBody };
}

void test("crear un gasto responde 201 con el pagador solicitante, fecha y participaciones", async () => {
    await withEntities(async (app) => {
        const { beto, group, expenseBody, ana } = await household(app);
        const date = "2026-11-01T10:00:00.000Z";
        const reply = await app.call("POST", "/api/v1/gastos", beto, expenseBody({ notes: "  nota ", date }));
        assert.equal(reply.status, 201);
        assert.deepEqual(Object.keys(reply.body).sort(), [
            "amountInCents",
            "categoryId",
            "categoryName",
            "createdAt",
            "date",
            "debts",
            "description",
            "folio",
            "groupId",
            "id",
            "notes",
            "paidBy",
            "participations",
            "shoppingListId",
            "updatedAt",
        ]);
        assert.equal(reply.body.shoppingListId, null);
        assert.equal(reply.body.paidBy, beto.user.id);
        assert.equal(reply.body.groupId, group.id);
        assert.equal(reply.body.notes, "nota");
        assert.equal(reply.body.date, date);
        const shares = reply.body.participations as Body[];
        assert.deepEqual(
            shares.map((share) => [share.userId, share.amountInCents]),
            [
                [ana.user.id, 600],
                [beto.user.id, 400],
            ],
        );
        assert.deepEqual(Object.keys(shares[0]).sort(), ["amountInCents", "createdAt", "expenseId", "id", "userId"]);
    });
});

void test("solo el administrador del hogar puede indicar otro pagador; un miembro recibe 403", async () => {
    await withEntities(async (app) => {
        const { ana, beto, expenseBody } = await household(app);
        const forbidden = await app.call("POST", "/api/v1/gastos", beto, expenseBody({ paidBy: ana.user.id }));
        assert.equal(forbidden.status, 403);
        const allowed = await app.call("POST", "/api/v1/gastos", ana, expenseBody({ paidBy: beto.user.id }));
        assert.equal(allowed.status, 201);
        assert.equal(allowed.body.paidBy, beto.user.id);
    });
});

void test("crear un gasto rechaza con 422 hogar o categoría inexistentes o eliminados, no miembros y repartos inválidos", async () => {
    await withEntities(async (app) => {
        const { ana, ajeno, expenseBody, group } = await household(app);
        const post = (who: Actor, overrides: Body) => app.call("POST", "/api/v1/gastos", who, expenseBody(overrides));
        const admin = await app.actor(UserRole.SYSTEM_ADMIN);

        assert.equal((await post(ana, { categoryId: randomUUID() })).status, 422);
        assert.equal((await post(admin, { groupId: randomUUID() })).status, 403);
        assert.equal(
            (await post(ana, { split: [{ userId: ajeno.user.id, amountInCents: 1000 }] })).status,
            422,
            "participante que no pertenece al hogar",
        );
        assert.equal(
            (await post(ana, { split: [{ userId: ana.user.id, amountInCents: 900 }] })).status,
            422,
            "el reparto no suma el monto",
        );
        assert.equal((await post(ana, { paidBy: ajeno.user.id })).status, 422, "pagador que no pertenece al hogar");
        await app.repos.groupRepository.softDelete(group.id, new Date());
        assert.equal((await post(ana, {})).status, 422, "hogar eliminado");
        assert.equal((await post(admin, {})).status, 403);
        const reply = await post(ana, {});
        assert.equal(errorCode(reply), "unprocessable_entity");
        assert.deepEqual((reply.body.error as Body).details, [
            { field: "groupId", reason: "group_deleted", message: "The household does not exist or was deleted." },
        ]);
    });
});

void test("crear un gasto valida la forma con 400: monto 0, tipos, claves desconocidas, split vacío o con usuarios repetidos", async () => {
    await withEntities(async (app) => {
        const { ana, expenseBody } = await household(app);
        const share = { userId: ana.user.id, amountInCents: 1000 };
        for (const overrides of [
            { amountInCents: 0 },
            { amountInCents: 10.5 },
            { amountInCents: "10" },
            { amountInCents: Number.MAX_SAFE_INTEGER + 1 },
            { description: "" },
            { description: "x".repeat(201) },
            { notes: "x".repeat(1001) },
            { date: "2026-11-01" },
            { date: "no es fecha" },
            { groupId: "1" },
            { extra: true },
            { split: [] },
            { split: [share, share] },
            { split: [{ userId: ana.user.id, amountInCents: 0 }] },
            { split: "todos" },
        ]) {
            const reply = await app.call("POST", "/api/v1/gastos", ana, expenseBody(overrides));
            assert.equal(reply.status, 400, JSON.stringify(overrides));
            assert.equal(errorCode(reply), "invalid_request");
        }
        const missing = await app.call("POST", "/api/v1/gastos", ana, {});
        assert.equal(missing.status, 400);
    });
});

void test("crear un gasto exige membresía con permiso de escritura: Lector del hogar 403, ajeno 403, Lector global 403, sin token 401", async () => {
    await withEntities(async (app) => {
        const { lector, ajeno, group, expenseBody } = await household(app);
        const lectorGlobal = await app.actor(UserRole.READER);
        await app.repos.groupMembershipRepository.save(
            new GroupMembership({ groupId: group.id, userId: lectorGlobal.user.id, role: GROUP_ADMIN }),
        );
        for (const who of [lector, ajeno, lectorGlobal]) {
            assert.equal((await app.call("POST", "/api/v1/gastos", who, expenseBody())).status, 403);
        }
        assert.equal((await app.call("POST", "/api/v1/gastos", undefined, expenseBody())).status, 401);
    });
});

void test("el listado exige groupId, filtra por categoría y rango y pagina con gastos recientes primero", async () => {
    await withEntities(async (app) => {
        const { ana, lector, ajeno, group, expenseBody, categoryId } = await household(app);
        const other = (await app.repos.expenseCategoryRepository.list({ page: 1, limit: 2 })).items[1].id;
        for (const [day, category] of [
            ["2026-10-01", categoryId],
            ["2026-10-15", other],
            ["2026-11-01", categoryId],
        ]) {
            const reply = await app.call(
                "POST",
                "/api/v1/gastos",
                ana,
                expenseBody({ categoryId: category, date: `${day}T12:00:00Z` }),
            );
            assert.equal(reply.status, 201);
        }
        const base = `/api/v1/gastos?grupo=${group.id}`;
        const all = await app.call("GET", base, lector);
        assert.equal(all.status, 200);
        assert.deepEqual([all.body.total, all.body.page, all.body.limit, all.body.totalPages], [3, 1, 20, 1]);
        assert.deepEqual(
            rows(all.body).map((row) => String(row.date).slice(0, 10)),
            ["2026-11-01", "2026-10-15", "2026-10-01"],
        );
        assert.equal((rows(all.body)[0].participations as Body[]).length, 2);
        assert.equal(all.headers.get("cache-control"), "no-store");

        assert.equal((await app.call("GET", `${base}&categoria=${other}`, ana)).body.total, 1);
        const ranged = await app.call(
            "GET",
            `${base}&from=${encodeURIComponent("2026-10-10T00:00:00Z")}&to=${encodeURIComponent("2026-10-20T00:00:00Z")}`,
            ana,
        );
        assert.equal(ranged.body.total, 1);
        const paged = await app.call("GET", `${base}&limit=2&page=2`, ana);
        assert.deepEqual([rows(paged.body).length, paged.body.totalPages], [1, 2]);

        assert.equal((await app.call("GET", "/api/v1/gastos", ana)).status, 400);
        for (const query of ["grupo=1", `groupId=${group.id}`, `${base}&limit=0`, `${base}&from=ayer`, `${base}&x=1`]) {
            const url = query.startsWith("/") ? query : `/api/v1/gastos?${query}`;
            assert.equal((await app.call("GET", url, ana)).status, 400, query);
        }
        assert.equal((await app.call("GET", base, ajeno)).status, 403);
        assert.equal((await app.call("GET", `/api/v1/gastos?grupo=${randomUUID()}`, ajeno)).status, 403);
        const admin = await app.actor(UserRole.SYSTEM_ADMIN);
        assert.equal((await app.call("GET", `/api/v1/gastos?grupo=${randomUUID()}`, admin)).status, 403);
    });
});

void test("el detalle muestra el gasto con participaciones; ajeno, inexistente y no UUID dan 403, también al administrador del sistema", async () => {
    await withEntities(async (app) => {
        const { ana, lector, ajeno, group } = await household(app);
        const expense = await app.seedExpense({ group, paidBy: ana.user, split: [[ana.user, 1000]] });
        const read = await app.call("GET", `/api/v1/gastos/${expense.id}`, lector);
        assert.equal(read.status, 200);
        assert.equal((read.body.participations as Body[]).length, 1);
        assert.equal((await app.call("GET", `/api/v1/gastos/${expense.id}`, ajeno)).status, 403);
        assert.equal((await app.call("GET", `/api/v1/gastos/${randomUUID()}`, ajeno)).status, 403);
        assert.equal((await app.call("GET", "/api/v1/gastos/1", ajeno)).status, 403);
        const admin = await app.actor(UserRole.SYSTEM_ADMIN);
        assert.equal((await app.call("GET", `/api/v1/gastos/${expense.id}`, admin)).status, 403);
        assert.equal((await app.call("GET", `/api/v1/gastos/${randomUUID()}`, admin)).status, 403);
        assert.equal((await app.call("GET", "/api/v1/gastos/1", admin)).status, 403);
        assert.equal((await app.call("GET", `/api/v1/gastos/${expense.id}`)).status, 401);
    });
});

void test("editar un gasto sin split cambia campos y conserva las participaciones; cambiar el monto con participaciones da 422", async () => {
    await withEntities(async (app) => {
        const { ana, group } = await household(app);
        const expense = await app.seedExpense({ group, paidBy: ana.user, split: [[ana.user, 1000]] });
        const path = `/api/v1/gastos/${expense.id}`;
        const edited = await app.call("PATCH", path, ana, { description: "Cena", notes: "x" });
        assert.equal(edited.status, 200);
        assert.deepEqual([edited.body.description, edited.body.notes, edited.body.amountInCents], ["Cena", "x", 1000]);
        assert.equal((edited.body.participations as Body[]).length, 1);
        assert.equal((await app.call("PATCH", path, ana, { notes: null })).body.notes, null);
        assert.equal((await app.call("PATCH", path, ana, { amountInCents: 2000 })).status, 422);
        assert.equal((await app.call("PATCH", path, ana, { categoryId: randomUUID() })).status, 422);
        assert.equal((await app.call("PATCH", path, ana, {})).status, 400);
        assert.equal((await app.call("PATCH", path, ana, { paidBy: ana.user.id })).status, 400);

        const bare = await app.seedExpense({ group, paidBy: ana.user });
        const raised = await app.call("PATCH", `/api/v1/gastos/${bare.id}`, ana, { amountInCents: 2500 });
        assert.equal(raised.status, 200);
        assert.equal(raised.body.amountInCents, 2500);
    });
});

void test("editar con split reemplaza todas las participaciones de forma atómica y exige que sumen el monto", async () => {
    await withEntities(async (app) => {
        const { ana, beto, ajeno, group } = await household(app);
        const expense = await app.seedExpense({
            group,
            paidBy: ana.user,
            split: [
                [ana.user, 600],
                [beto.user, 400],
            ],
        });
        const path = `/api/v1/gastos/${expense.id}`;
        const before = await app.repos.expenseParticipationRepository.findByExpense(expense.id);

        const replaced = await app.call("PATCH", path, ana, {
            amountInCents: 3000,
            split: [{ userId: beto.user.id, amountInCents: 3000 }],
        });
        assert.equal(replaced.status, 200);
        assert.deepEqual(
            (replaced.body.participations as Body[]).map((share) => [share.userId, share.amountInCents]),
            [[beto.user.id, 3000]],
        );
        const active = await app.repos.expenseParticipationRepository.findByExpense(expense.id);
        assert.equal(active.length, 1);
        assert.ok(before.every((old) => !active.some((share) => share.id === old.id)));
        const archived = await app.repos.expenseParticipationRepository.list({
            expenseId: expense.id,
            includeDeleted: true,
            page: 1,
            limit: 10,
        });
        assert.equal(archived.total, 3);

        const mismatch = await app.call("PATCH", path, ana, { split: [{ userId: ana.user.id, amountInCents: 1 }] });
        assert.equal(mismatch.status, 422);
        const stranger = await app.call("PATCH", path, ana, {
            split: [{ userId: ajeno.user.id, amountInCents: 3000 }],
        });
        assert.equal(stranger.status, 422);
        const unchanged = await app.repos.expenseParticipationRepository.findByExpense(expense.id);
        assert.deepEqual(
            unchanged.map((share) => share.id),
            active.map((share) => share.id),
        );
    });
});

void test("solo el pagador o el administrador del hogar editan y borran un gasto; el resto recibe 403", async () => {
    await withEntities(async (app) => {
        const { ana, beto, lector, ajeno, group } = await household(app);
        const expense = await app.seedExpense({ group, paidBy: beto.user, split: [[beto.user, 1000]] });
        const path = `/api/v1/gastos/${expense.id}`;
        for (const who of [lector, ajeno]) {
            assert.equal((await app.call("PATCH", path, who, { description: "X" })).status, 403);
            assert.equal((await app.call("DELETE", path, who)).status, 403);
        }
        const other = await app.seedExpense({ group, paidBy: ana.user });
        assert.equal((await app.call("PATCH", `/api/v1/gastos/${other.id}`, beto, { description: "X" })).status, 403);
        assert.equal((await app.call("DELETE", `/api/v1/gastos/${other.id}`, beto)).status, 403);
        assert.equal((await app.call("PATCH", path, beto, { description: "Mío" })).status, 200);
        assert.equal((await app.call("PATCH", path, ana, { description: "Admin" })).status, 200);
        assert.equal((await app.call("DELETE", path, ana)).status, 204);
    });
});

void test("borrar un gasto marca también sus participaciones, responde 204 y después GET, PATCH y DELETE dan 404", async () => {
    await withEntities(async (app) => {
        const { ana, beto, lector, group } = await household(app);
        const expense = await app.seedExpense({
            group,
            paidBy: ana.user,
            split: [
                [ana.user, 600],
                [beto.user, 400],
            ],
        });
        const path = `/api/v1/gastos/${expense.id}`;
        const removed = await app.call("DELETE", path, ana);
        assert.equal(removed.status, 204);
        assert.deepEqual(removed.body, {});
        assert.deepEqual(await app.repos.expenseParticipationRepository.findByExpense(expense.id), []);

        for (const method of ["GET", "PATCH", "DELETE"]) {
            const reply = await app.call(method, path, ana, method === "PATCH" ? { description: "X" } : undefined);
            assert.equal(reply.status, 404, method);
        }
        assert.equal((await app.call("GET", path, lector)).status, 404);
        const list = await app.call("GET", `/api/v1/gastos?grupo=${group.id}`, ana);
        assert.equal(list.body.total, 0);
        assert.equal((await app.call("GET", `/api/v1/participaciongastos?expenseId=${expense.id}`, ana)).status, 404);
    });
});

void test("si falla guardar una participación al crear un gasto no queda ni el gasto ni las participaciones", async () => {
    await withEntities(async (app) => {
        const { ana, group, expenseBody } = await household(app);
        const repository = app.repos.expenseParticipationRepository;
        const original = repository.save.bind(repository);
        let calls = 0;
        repository.save = (participation) => {
            calls += 1;
            return calls === 2 ? Promise.reject(new Error("falla inyectada")) : original(participation);
        };
        const reply = await app.call("POST", "/api/v1/gastos", ana, expenseBody());
        repository.save = original;
        assert.equal(reply.status, 500);
        assert.equal((await app.repos.expenseRepository.search({ groupId: group.id, page: 1, limit: 10 })).total, 0);
        assert.deepEqual(await repository.list({ page: 1, limit: 10 }).then((page) => page.total), 0);
    });
});

void test("los métodos no admitidos de gastos responden 405 con Allow tras autorizar", async () => {
    await withEntities(async (app) => {
        const { ana } = await household(app);
        const collection = await app.call("PUT", "/api/v1/gastos", ana, {});
        assert.equal(collection.status, 405);
        assert.equal(collection.headers.get("allow"), "GET, HEAD, POST");
        assert.equal((await app.call("POST", `/api/v1/gastos/${randomUUID()}`, ana, {})).status, 405);
        assert.equal((await app.call("PUT", "/api/v1/gastos")).status, 401);
    });
});
