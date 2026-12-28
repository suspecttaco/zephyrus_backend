import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { GroupMembership } from "../src/domain/entities/group-membership.js";
import { DomainEventType } from "../src/domain/domain-event-types.js";
import { GroupRole, UserRole } from "../src/domain/enums.js";
import { errorCode, rows, withEntities } from "./support/entities-support.js";
import type { EntitiesApp, Reply } from "./support/entities-support.js";
import { makeEvent } from "./support/domain-events.js";

const BASE = "/api/v1/eventos";
const DTO_KEYS = ["actorId", "aggregate", "aggregateId", "groupId", "id", "occurredAt", "payload", "sequence", "type"];

// El administrador ve lo de sus hogares: las entradas sembradas por defecto pertenecen a uno suyo.
const HOME = randomUUID();

const homeEvent = (overrides: Parameters<typeof makeEvent>[0] = {}) => makeEvent({ groupId: HOME, ...overrides });

async function admin(app: EntitiesApp) {
    const who = await app.actor(UserRole.SYSTEM_ADMIN);
    await app.repos.groupMembershipRepository.save(
        new GroupMembership({ groupId: HOME, userId: who.user.id, role: GroupRole.READER }),
    );
    return who;
}

async function seed(app: EntitiesApp, count: number, overrides: Parameters<typeof makeEvent>[0] = {}) {
    const events = [];
    for (let index = 0; index < count; index += 1) {
        const event = homeEvent({ occurredAt: new Date(Date.UTC(2026, 10, 1 + index)), ...overrides });
        await app.repos.eventRepository.append(event);
        events.push(event);
    }
    return events;
}

const idsOf = (reply: Reply): unknown[] => rows(reply.body).map((item) => item.id);

void test("R19: 200 con el envelope plano, no-store, valores por defecto y DTO sin ipAddress, before ni after", async () => {
    await withEntities(async (app) => {
        const who = await admin(app);
        const [first, second] = await seed(app, 2, { ipAddress: "10.9.9.9", before: { a: 1 }, after: { a: 2 } });
        const reply = await app.call("GET", BASE, who);
        assert.equal(reply.status, 200);
        assert.equal(reply.headers.get("cache-control"), "no-store");
        assert.deepEqual(Object.keys(reply.body).sort(), ["data", "limit", "page", "total", "totalPages"]);
        assert.deepEqual([reply.body.page, reply.body.limit, reply.body.total, reply.body.totalPages], [1, 20, 2, 1]);
        assert.deepEqual(idsOf(reply), [second.id, first.id]);
        const [item] = rows(reply.body);
        assert.deepEqual(Object.keys(item).sort(), DTO_KEYS);
        assert.equal(item.sequence, 2);
        assert.equal(item.occurredAt, second.occurredAt.toISOString());
        assert.deepEqual(item.payload, second.payload);
        assert.doesNotMatch(JSON.stringify(reply.body), /10\.9\.9\.9|ipAddress|"before"|"after"/);
    });
});

void test("R19: una pagina vacia responde 200 con total 0 y totalPages 0", async () => {
    await withEntities(async (app) => {
        const reply = await app.call("GET", BASE, await admin(app));
        assert.equal(reply.status, 200);
        assert.deepEqual(reply.body, { data: [], page: 1, limit: 20, total: 0, totalPages: 0 });
    });
});

void test("R19: pagina con limit, page, total y totalPages, y orden por sequence desc por defecto", async () => {
    await withEntities(async (app) => {
        const who = await admin(app);
        const events = await seed(app, 5);
        const first = await app.call("GET", `${BASE}?limit=2&page=1`, who);
        const last = await app.call("GET", `${BASE}?limit=2&page=3`, who);
        assert.deepEqual([first.body.total, first.body.totalPages, first.body.limit], [5, 3, 2]);
        assert.deepEqual(idsOf(first), [events[4].id, events[3].id]);
        assert.deepEqual(idsOf(last), [events[0].id]);
        assert.deepEqual(idsOf(await app.call("GET", `${BASE}?limit=2&page=9`, who)), []);
        assert.deepEqual(idsOf(await app.call("GET", `${BASE}?order=asc&limit=2`, who)), [events[0].id, events[1].id]);
        assert.deepEqual(idsOf(await app.call("GET", `${BASE}?order=ASC&limit=1`, who)), [events[0].id]);
    });
});

void test("R19: sortBy occurredAt ordena por instante en ambas direcciones", async () => {
    await withEntities(async (app) => {
        const who = await admin(app);
        const late = homeEvent({ occurredAt: new Date("2026-12-01T00:00:00.000Z") });
        const early = homeEvent({ occurredAt: new Date("2026-01-01T00:00:00.000Z") });
        await app.repos.eventRepository.append(late);
        await app.repos.eventRepository.append(early);
        assert.deepEqual(idsOf(await app.call("GET", `${BASE}?sortBy=occurredAt&order=asc`, who)), [early.id, late.id]);
        assert.deepEqual(idsOf(await app.call("GET", `${BASE}?sortBy=occurredAt&order=desc`, who)), [
            late.id,
            early.id,
        ]);
        assert.deepEqual(idsOf(await app.call("GET", `${BASE}?sortBy=sequence&order=desc`, who)), [early.id, late.id]);
    });
});

void test("R20: filtra por tipo, agregado y agregadoId", async () => {
    await withEntities(async (app) => {
        const who = await admin(app);
        const created = homeEvent({ type: DomainEventType.EXPENSE_CREATED });
        const deleted = homeEvent({ type: DomainEventType.EXPENSE_DELETED, aggregateId: created.aggregateId });
        const account = homeEvent({ type: DomainEventType.ACCOUNT_CREATED, groupId: null, actorId: who.user.id });
        for (const event of [created, deleted, account]) await app.repos.eventRepository.append(event);
        const byType = await app.call("GET", `${BASE}?tipo=expense.deleted`, who);
        assert.deepEqual(idsOf(byType), [deleted.id]);
        assert.deepEqual(idsOf(await app.call("GET", `${BASE}?agregado=account`, who)), [account.id]);
        assert.deepEqual(idsOf(await app.call("GET", `${BASE}?agregadoId=${created.aggregateId}`, who)), [
            deleted.id,
            created.id,
        ]);
        assert.deepEqual(
            idsOf(
                await app.call(
                    "GET",
                    `${BASE}?agregado=expense&agregadoId=${created.aggregateId}&tipo=expense.created`,
                    who,
                ),
            ),
            [created.id],
        );
        assert.equal((await app.call("GET", `${BASE}?agregado=settlement`, who)).body.total, 0);
        const upper = await app.call("GET", `${BASE}?agregadoId=${created.aggregateId.toUpperCase()}`, who);
        assert.equal(upper.body.total, 2);
    });
});

void test("R20: filtra por grupo, y con grupo + tipo + fechas combina todo", async () => {
    await withEntities(async (app) => {
        const who = await admin(app);
        const owner = await app.actor();
        const group = await app.seedGroup(owner.user, [[who.user, GroupRole.READER]]);
        const inRange = homeEvent({ groupId: group.id, occurredAt: new Date("2026-06-15T00:00:00.000Z") });
        const outRange = homeEvent({ groupId: group.id, occurredAt: new Date("2026-08-15T00:00:00.000Z") });
        const otherType = homeEvent({
            type: DomainEventType.SETTLEMENT_CREATED,
            groupId: group.id,
            occurredAt: new Date("2026-06-16T00:00:00.000Z"),
        });
        const elsewhere = homeEvent({ groupId: randomUUID(), occurredAt: new Date("2026-06-15T00:00:00.000Z") });
        for (const event of [inRange, outRange, otherType, elsewhere]) await app.repos.eventRepository.append(event);
        const byGroup = await app.call("GET", `${BASE}?grupo=${group.id}`, who);
        assert.equal(byGroup.status, 200);
        assert.equal(byGroup.body.total, 3);
        const combined = await app.call(
            "GET",
            `${BASE}?grupo=${group.id}&tipo=expense.created&from=2026-06-01T00:00:00Z&to=2026-07-01T00:00:00Z`,
            who,
        );
        assert.deepEqual(idsOf(combined), [inRange.id]);
    });
});

void test("R20: from es inclusivo, to es exclusivo y acepta offsets", async () => {
    await withEntities(async (app) => {
        const who = await admin(app);
        const events = await seed(app, 4);
        const at = (index: number) => events[index].occurredAt.toISOString();
        const reply = await app.call("GET", `${BASE}?from=${at(1)}&to=${at(3)}&order=asc`, who);
        assert.deepEqual(idsOf(reply), [events[1].id, events[2].id]);
        assert.equal((await app.call("GET", `${BASE}?from=${at(2)}`, who)).body.total, 2);
        assert.equal((await app.call("GET", `${BASE}?to=${at(1)}`, who)).body.total, 1);
        const shifted = new Date(events[1].occurredAt.getTime()).toISOString().replace("Z", "+00:00");
        assert.equal(
            (await app.call("GET", `${BASE}?from=${encodeURIComponent(shifted)}&to=${at(3)}`, who)).body.total,
            2,
        );
    });
});

void test("R20: parametros desconocidos, repetidos, fuera de lista o mal formados dan 400 invalid_request con details", async () => {
    await withEntities(async (app) => {
        const who = await admin(app);
        const bad = [
            "?foo=1",
            "?leida=true",
            "?tipo=expense.created&tipo=expense.deleted",
            "?tipo=expense.exploded",
            "?tipo=EXPENSE.CREATED",
            "?agregado=group",
            "?agregadoId=no-es-uuid",
            "?grupo=123",
            "?from=2026-06-01",
            "?from=2026-06-01T00:00:00",
            "?to=ayer",
            "?from=2026-07-01T00:00:00Z&to=2026-06-01T00:00:00Z",
            "?from=2026-07-01T00:00:00Z&to=2026-07-01T00:00:00Z",
            "?page=0",
            "?page=1.5",
            "?limit=0",
            "?limit=101",
            "?limit=",
            "?sortBy=id",
            "?sortBy=occurredAt&sortBy=sequence",
            "?order=sideways",
            "?page=-1",
        ];
        for (const query of bad) {
            const reply = await app.call("GET", `${BASE}${query}`, who);
            assert.equal(reply.status, 400, query);
            assert.equal(errorCode(reply), "invalid_request", query);
            const details = (reply.body.error as { details?: unknown[] }).details;
            assert.ok(Array.isArray(details) && details.length > 0, query);
        }
    });
});

void test("R21: sin token o con token invalido da 401 antes de validar la consulta", async () => {
    await withEntities(async (app) => {
        assert.equal((await app.call("GET", BASE)).status, 401);
        assert.equal((await app.call("GET", `${BASE}?foo=1`)).status, 401);
        const forged = await app.send("GET", BASE, { token: "a.b.c" });
        assert.equal(forged.status, 401);
    });
});

void test("R19: otros metodos dan 405 con Allow: GET, HEAD, y HEAD responde 200 sin cuerpo", async () => {
    await withEntities(async (app) => {
        const who = await app.actor();
        for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
            const reply = await app.call(method, BASE, who, method === "DELETE" ? undefined : {});
            assert.equal(reply.status, 405, method);
            assert.equal(reply.headers.get("allow"), "GET, HEAD", method);
        }
        const unauthenticated = await app.call("POST", BASE, undefined, {});
        assert.equal(unauthenticated.status, 401);
        const head = await app.send("HEAD", BASE, { token: who.token });
        assert.equal(head.status, 200);
        assert.equal(await head.text(), "");
    });
});

void test("R21: el orden de validacion es 401, 400 y 403, tambien para el administrador del sistema", async () => {
    await withEntities(async (app) => {
        const member = await app.actor();
        const global = await admin(app);
        const stranger = randomUUID();
        const invalidAndForeign = await app.call("GET", `${BASE}?grupo=${stranger}&limit=0`, member);
        assert.equal(invalidAndForeign.status, 400);
        assert.equal((await app.call("GET", `${BASE}?grupo=${stranger}`, member)).status, 403);
        assert.equal((await app.call("GET", `${BASE}?grupo=${stranger}`, global)).status, 403);
        assert.equal((await app.call("GET", `${BASE}?grupo=${stranger}&limit=0`, global)).status, 400);
    });
});

void test("R21: los tres roles de sistema pueden leer el endpoint", async () => {
    await withEntities(async (app) => {
        for (const role of Object.values(UserRole)) {
            const reply = await app.call("GET", BASE, await app.actor(role));
            assert.equal(reply.status, 200, role);
        }
    });
});

void test("R19: el listado es de solo lectura: no registra eventos", async () => {
    await withEntities(async (app) => {
        const who = await admin(app);
        await seed(app, 2);
        const before = (await app.repos.eventRepository.readAfter(0, 100)).length;
        await app.call("GET", BASE, who);
        await app.call("GET", `${BASE}?foo=1`, who);
        assert.equal((await app.repos.eventRepository.readAfter(0, 100)).length, before);
    });
});

void test("R19: el payload de un evento real llega tal cual y el cuerpo es un Body plano", async () => {
    await withEntities(async (app) => {
        const owner = await app.actor();
        const group = await app.seedGroup(owner.user);
        const categoryId = await app.firstCategoryId();
        const created = await app.call("POST", "/api/v1/gastos", owner, {
            groupId: group.id,
            categoryId,
            description: "Super",
            amountInCents: 250,
            split: [{ userId: owner.user.id, amountInCents: 250 }],
        });
        assert.equal(created.status, 201);
        const reply = await app.call("GET", `${BASE}?grupo=${group.id}`, owner);
        assert.equal(reply.status, 200);
        const [item] = rows(reply.body);
        assert.equal(item.type, "expense.created");
        assert.equal(item.aggregate, "expense");
        assert.equal(item.aggregateId, created.body.id);
        assert.equal(item.actorId, owner.user.id);
        assert.equal(item.groupId, group.id);
        assert.deepEqual(item.payload, { amountInCents: 250, paidBy: owner.user.id, participantCount: 1 });
    });
});
