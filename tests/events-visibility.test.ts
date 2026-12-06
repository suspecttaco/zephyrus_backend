import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { GroupMembership } from "../src/domain/entities/group-membership.js";
import { GroupRole, UserRole } from "../src/domain/enums.js";
import { rows, withEntities } from "./support/entities-support.js";
import type { Actor, EntitiesApp, Reply } from "./support/entities-support.js";
import { makeEvent } from "./support/domain-events.js";

const BASE = "/api/v1/eventos";

async function world(app: EntitiesApp) {
    const ana = await app.actor();
    const beto = await app.actor();
    const carla = await app.actor();
    const lector = await app.actor();
    const solo = await app.actor();
    const admin = await app.actor(UserRole.HOUSEHOLD_ADMIN);
    const casaA = await app.seedGroup(ana.user, [
        [carla.user, GroupRole.MEMBER],
        [lector.user, GroupRole.READER],
    ]);
    const casaB = await app.seedGroup(beto.user);
    const categoryId = await app.firstCategoryId();
    const spend = async (who: Actor, groupId: string, amountInCents: number): Promise<string> => {
        const reply = await app.call("POST", "/api/v1/gastos", who, {
            groupId,
            categoryId,
            description: "Compra",
            amountInCents,
            split: [{ userId: who.user.id, amountInCents }],
        });
        assert.equal(reply.status, 201);
        return String(reply.body.id);
    };
    const expenseA1 = await spend(ana, casaA.id, 100);
    const expenseA2 = await spend(carla, casaA.id, 200);
    const expenseB = await spend(beto, casaB.id, 300);
    const personalAna = makeEvent({ groupId: null, actorId: ana.user.id });
    const personalBeto = makeEvent({ groupId: null, actorId: beto.user.id });
    await app.repos.eventRepository.append(personalAna);
    await app.repos.eventRepository.append(personalBeto);
    const list = (who: Actor, query = ""): Promise<Reply> => app.call("GET", `${BASE}${query}`, who);
    return {
        ana,
        beto,
        carla,
        lector,
        solo,
        admin,
        casaA,
        casaB,
        expenseA1,
        expenseA2,
        expenseB,
        personalAna,
        personalBeto,
        list,
    };
}

const aggregateIds = (reply: Reply): unknown[] => rows(reply.body).map((item) => item.aggregateId);

void test("R22: un miembro ve solo los eventos de su hogar y sus eventos personales", async () => {
    await withEntities(async (app) => {
        const w = await world(app);
        const reply = await w.list(w.ana);
        assert.equal(reply.status, 200);
        assert.deepEqual(new Set(aggregateIds(reply)), new Set([w.expenseA1, w.expenseA2, w.personalAna.aggregateId]));
        assert.equal(reply.body.total, 3);
        const beto = await w.list(w.beto);
        assert.deepEqual(new Set(aggregateIds(beto)), new Set([w.expenseB, w.personalBeto.aggregateId]));
    });
});

void test("R22: otro miembro del hogar ve los eventos de todo el hogar, incluidos los de otros actores", async () => {
    await withEntities(async (app) => {
        const w = await world(app);
        const reply = await w.list(w.carla);
        assert.deepEqual(new Set(aggregateIds(reply)), new Set([w.expenseA1, w.expenseA2]));
        assert.equal(reply.body.total, 2);
    });
});

void test("R22: un lector del hogar tambien los ve", async () => {
    await withEntities(async (app) => {
        const w = await world(app);
        const reply = await w.list(w.lector);
        assert.equal(reply.status, 200);
        assert.equal(reply.body.total, 2);
    });
});

void test("R22: un usuario sin hogar solo ve sus eventos personales (ninguno si no tiene)", async () => {
    await withEntities(async (app) => {
        const w = await world(app);
        const reply = await w.list(w.solo);
        assert.deepEqual(reply.body, { data: [], page: 1, limit: 20, total: 0, totalPages: 0 });
        const mine = makeEvent({ groupId: null, actorId: w.solo.user.id });
        await app.repos.eventRepository.append(mine);
        assert.deepEqual(aggregateIds(await w.list(w.solo)), [mine.aggregateId]);
    });
});

void test("R22: el administrador global ve todos los eventos", async () => {
    await withEntities(async (app) => {
        const w = await world(app);
        const reply = await w.list(w.admin);
        assert.equal(reply.body.total, 5);
        assert.deepEqual(
            new Set(aggregateIds(reply)),
            new Set([w.expenseA1, w.expenseA2, w.expenseB, w.personalAna.aggregateId, w.personalBeto.aggregateId]),
        );
        const filtered = await w.list(w.admin, `?grupo=${w.casaB.id}`);
        assert.deepEqual(aggregateIds(filtered), [w.expenseB]);
    });
});

void test("R22: total y totalPages se calculan sobre el conjunto ya filtrado", async () => {
    await withEntities(async (app) => {
        const w = await world(app);
        const page = await w.list(w.ana, "?limit=2");
        assert.deepEqual([page.body.total, page.body.totalPages, rows(page.body).length], [3, 2, 2]);
        const second = await w.list(w.ana, "?limit=2&page=2");
        assert.equal(rows(second.body).length, 1);
        const all = await w.list(w.admin, "?limit=2");
        assert.deepEqual([all.body.total, all.body.totalPages], [5, 3]);
    });
});

void test("R20/R22: un grupo ajeno da 403 y un agregadoId ajeno no revela nada", async () => {
    await withEntities(async (app) => {
        const w = await world(app);
        const foreign = await w.list(w.ana, `?grupo=${w.casaB.id}`);
        assert.equal(foreign.status, 403);
        assert.doesNotMatch(JSON.stringify(foreign.body), new RegExp(w.expenseB));
        const unknown = await w.list(w.ana, `?grupo=${randomUUID()}`);
        assert.equal(unknown.status, 403);
        assert.deepEqual(unknown.body, foreign.body);
        const probe = await w.list(w.ana, `?agregadoId=${w.expenseB}`);
        assert.equal(probe.status, 200);
        assert.deepEqual([probe.body.total, rows(probe.body).length], [0, 0]);
        const personal = await w.list(w.ana, `?agregadoId=${w.personalBeto.aggregateId}`);
        assert.equal(personal.body.total, 0);
        const own = await w.list(w.ana, `?grupo=${w.casaA.id}`);
        assert.equal(own.body.total, 2);
    });
});

void test("R20: el administrador recibe 404 si el hogar no existe y 200 si existe", async () => {
    await withEntities(async (app) => {
        const w = await world(app);
        assert.equal((await w.list(w.admin, `?grupo=${randomUUID()}`)).status, 404);
        assert.equal((await w.list(w.admin, `?grupo=${w.casaA.id}`)).status, 200);
    });
});

void test("R22: quien deja un hogar pierde la visibilidad de sus eventos", async () => {
    await withEntities(async (app) => {
        const w = await world(app);
        assert.equal((await w.list(w.carla)).body.total, 2);
        await app.repos.groupMembershipRepository.remove(w.casaA.id, w.carla.user.id);
        const after = await w.list(w.carla);
        assert.equal(after.status, 200);
        assert.equal(after.body.total, 0);
        assert.equal((await w.list(w.carla, `?grupo=${w.casaA.id}`)).status, 403);
    });
});

void test("R22: sumarse a un hogar da visibilidad de sus eventos pasados", async () => {
    await withEntities(async (app) => {
        const w = await world(app);
        assert.equal((await w.list(w.solo)).body.total, 0);
        await app.repos.groupMembershipRepository.save(
            new GroupMembership({ groupId: w.casaA.id, userId: w.solo.user.id, role: GroupRole.MEMBER }),
        );
        assert.equal((await w.list(w.solo)).body.total, 2);
    });
});
