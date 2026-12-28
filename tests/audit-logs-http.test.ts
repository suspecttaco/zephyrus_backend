import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { GroupMembership } from "../src/domain/entities/group-membership.js";
import { DomainEventType } from "../src/domain/domain-event-types.js";
import { GroupRole, UserRole } from "../src/domain/enums.js";
import { errorCode, rows, withEntities } from "./support/entities-support.js";
import type { EntitiesApp, Reply } from "./support/entities-support.js";
import { allEntries, makeAuditEntry } from "./support/audit-log.js";
import { makeSecurityEntry } from "./support/security-audit.js";

const BASE = "/api/v1/bitacora";
const DTO_KEYS = [
    "action",
    "actorId",
    "after",
    "before",
    "entity",
    "entityId",
    "eventId",
    "groupId",
    "id",
    "ipAddress",
    "occurredAt",
    "outcome",
    "reason",
    "resource",
    "sequence",
    "subject",
];

// El administrador ve lo de sus hogares: las entradas sembradas por defecto pertenecen a uno suyo.
const HOME = randomUUID();

const homeEntry = (overrides: Parameters<typeof makeAuditEntry>[0] = {}) =>
    makeAuditEntry({ groupId: HOME, ...overrides });

async function admin(app: EntitiesApp) {
    const who = await app.actor(UserRole.SYSTEM_ADMIN);
    await app.repos.groupMembershipRepository.save(
        new GroupMembership({ groupId: HOME, userId: who.user.id, role: GroupRole.READER }),
    );
    return who;
}

async function seed(app: EntitiesApp, count: number, overrides: Parameters<typeof makeAuditEntry>[0] = {}) {
    const entries = [];
    for (let index = 0; index < count; index += 1) {
        const entry = homeEntry({ occurredAt: new Date(Date.UTC(2026, 10, 1 + index)), ...overrides });
        await app.repos.auditLogRepository.append(entry);
        entries.push(entry);
    }
    return entries;
}

const idsOf = (reply: Reply): unknown[] => rows(reply.body).map((item) => item.id);

void test("R11: 200 con el envelope plano, no-store, valores por defecto y el DTO con IP y estados", async () => {
    await withEntities(async (app) => {
        const who = await admin(app);
        const [first, second] = await seed(app, 2, {
            ipAddress: "10.9.9.9",
            before: { a: 1 },
            after: { a: 2 },
        });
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
        assert.equal(item.ipAddress, "10.9.9.9");
        assert.deepEqual(item.before, { a: 1 });
        assert.deepEqual(item.after, { a: 2 });
        assert.equal(item.eventId, second.eventId);
        assert.equal(item.action, "expense.created");
        assert.equal(item.entity, "expense");
        assert.deepEqual([item.outcome, item.reason, item.resource, item.subject], ["success", null, null, null]);
    });
});

void test("R11: una pagina vacia responde 200 con total 0 y totalPages 0", async () => {
    await withEntities(async (app) => {
        const reply = await app.call("GET", BASE, await admin(app));
        assert.equal(reply.status, 200);
        assert.deepEqual(reply.body, { data: [], page: 1, limit: 20, total: 0, totalPages: 0 });
    });
});

void test("R11: pagina con limit, page, total y totalPages, y orden por sequence desc por defecto", async () => {
    await withEntities(async (app) => {
        const who = await admin(app);
        const entries = await seed(app, 5);
        const first = await app.call("GET", `${BASE}?limit=2&page=1`, who);
        const last = await app.call("GET", `${BASE}?limit=2&page=3`, who);
        assert.deepEqual([first.body.total, first.body.totalPages, first.body.limit], [5, 3, 2]);
        assert.deepEqual(idsOf(first), [entries[4].id, entries[3].id]);
        assert.deepEqual(idsOf(last), [entries[0].id]);
        assert.deepEqual(idsOf(await app.call("GET", `${BASE}?limit=2&page=9`, who)), []);
        assert.deepEqual(idsOf(await app.call("GET", `${BASE}?order=asc&limit=2`, who)), [
            entries[0].id,
            entries[1].id,
        ]);
        assert.deepEqual(idsOf(await app.call("GET", `${BASE}?order=ASC&limit=1`, who)), [entries[0].id]);
        assert.equal((await app.call("GET", `${BASE}?limit=100`, who)).status, 200);
    });
});

void test("R11: sortBy occurredAt ordena por instante en ambas direcciones", async () => {
    await withEntities(async (app) => {
        const who = await admin(app);
        const late = homeEntry({ occurredAt: new Date("2026-12-01T00:00:00.000Z") });
        const early = homeEntry({ occurredAt: new Date("2026-01-01T00:00:00.000Z") });
        await app.repos.auditLogRepository.append(late);
        await app.repos.auditLogRepository.append(early);
        assert.deepEqual(idsOf(await app.call("GET", `${BASE}?sortBy=occurredAt&order=asc`, who)), [early.id, late.id]);
        assert.deepEqual(idsOf(await app.call("GET", `${BASE}?sortBy=occurredAt&order=desc`, who)), [
            late.id,
            early.id,
        ]);
        assert.deepEqual(idsOf(await app.call("GET", `${BASE}?sortBy=sequence&order=desc`, who)), [early.id, late.id]);
    });
});

void test("R12: filtra por actor, entidad, entidadId y accion, con total sobre el conjunto filtrado", async () => {
    await withEntities(async (app) => {
        const who = await admin(app);
        const actor = randomUUID();
        const created = homeEntry({ action: DomainEventType.EXPENSE_CREATED, actorId: actor });
        const deleted = homeEntry({
            action: DomainEventType.EXPENSE_DELETED,
            entityId: created.entityId,
            actorId: actor,
        });
        const account = homeEntry({
            action: DomainEventType.ACCOUNT_CREATED,
            groupId: null,
            actorId: who.user.id,
        });
        for (const entry of [created, deleted, account]) await app.repos.auditLogRepository.append(entry);
        assert.deepEqual(idsOf(await app.call("GET", `${BASE}?actor=${actor}`, who)), [deleted.id, created.id]);
        assert.deepEqual(idsOf(await app.call("GET", `${BASE}?entidad=account`, who)), [account.id]);
        assert.deepEqual(idsOf(await app.call("GET", `${BASE}?entidadId=${created.entityId}`, who)), [
            deleted.id,
            created.id,
        ]);
        assert.deepEqual(idsOf(await app.call("GET", `${BASE}?accion=expense.deleted`, who)), [deleted.id]);
        assert.deepEqual(
            idsOf(
                await app.call(
                    "GET",
                    `${BASE}?entidad=expense&entidadId=${created.entityId}&accion=expense.created&actor=${actor}`,
                    who,
                ),
            ),
            [created.id],
        );
        const paged = await app.call("GET", `${BASE}?actor=${actor}&limit=1`, who);
        assert.deepEqual([paged.body.total, paged.body.totalPages, rows(paged.body).length], [2, 2, 1]);
        assert.equal((await app.call("GET", `${BASE}?entidad=settlement`, who)).body.total, 0);
        assert.equal((await app.call("GET", `${BASE}?actor=${randomUUID()}`, who)).body.total, 0);
        assert.equal((await app.call("GET", `${BASE}?actor=${actor.toUpperCase()}`, who)).body.total, 2);
    });
});

void test("R12: from es inclusivo, to es exclusivo y acepta offsets, combinado con otros filtros", async () => {
    await withEntities(async (app) => {
        const who = await admin(app);
        const entries = await seed(app, 4);
        const at = (index: number) => entries[index].occurredAt.toISOString();
        const reply = await app.call("GET", `${BASE}?from=${at(1)}&to=${at(3)}&order=asc`, who);
        assert.deepEqual(idsOf(reply), [entries[1].id, entries[2].id]);
        assert.equal((await app.call("GET", `${BASE}?from=${at(2)}`, who)).body.total, 2);
        assert.equal((await app.call("GET", `${BASE}?to=${at(1)}`, who)).body.total, 1);
        const shifted = entries[1].occurredAt.toISOString().replace("Z", "+00:00");
        assert.equal(
            (await app.call("GET", `${BASE}?from=${encodeURIComponent(shifted)}&to=${at(3)}`, who)).body.total,
            2,
        );
        const combined = await app.call(
            "GET",
            `${BASE}?from=${at(0)}&to=${at(3)}&actor=${entries[2].actorId}&accion=expense.created`,
            who,
        );
        assert.deepEqual(idsOf(combined), [entries[2].id]);
    });
});

void test("R12: parametros desconocidos, repetidos, fuera de lista o mal formados dan 400 invalid_request con details", async () => {
    await withEntities(async (app) => {
        const who = await admin(app);
        const bad = [
            "?foo=1",
            "?grupo=" + randomUUID(),
            "?tipo=expense.created",
            "?accion=expense.created&accion=expense.deleted",
            "?accion=expense.exploded",
            "?accion=EXPENSE.CREATED",
            "?entidad=group",
            "?entidad=expense&entidad=account",
            "?entidadId=no-es-uuid",
            "?actor=123",
            "?actor=" + randomUUID() + "&actor=" + randomUUID(),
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

void test("R13: sin token o con token invalido da 401, tambien antes de validar la consulta", async () => {
    await withEntities(async (app) => {
        assert.equal((await app.call("GET", BASE)).status, 401);
        assert.equal((await app.call("GET", `${BASE}?foo=1`)).status, 401);
        assert.equal((await app.send("GET", BASE, { token: "a.b.c" })).status, 401);
    });
});

void test("R13/R14: READER y MEMBER reciben 403 aun filtrando por su propio entidadId o actor, y el admin 200", async () => {
    await withEntities(async (app) => {
        const member = await app.actor(UserRole.MEMBER);
        const reader = await app.actor(UserRole.READER);
        const viewer = await admin(app);
        const group = await app.seedGroup(member.user, [[viewer.user, GroupRole.READER]]);
        await app.repos.auditLogRepository.append(
            homeEntry({ actorId: member.user.id, entityId: member.user.id, groupId: group.id }),
        );
        for (const who of [member, reader]) {
            for (const query of [
                "",
                `?actor=${member.user.id}`,
                `?entidadId=${member.user.id}`,
                `?grupo=${group.id}`,
            ]) {
                const reply = await app.call("GET", `${BASE}${query}`, who);
                assert.equal(reply.status, 403, `${who.user.role}${query}`);
            }
        }
        assert.equal(
            (await app.call("GET", `${BASE}?actor=${member.user.id}&accion=expense.created`, viewer)).body.total,
            1,
        );
    });
});

void test("R13/R14: el cuerpo del 403 es generico y no revela si existen entradas ni cuantas", async () => {
    await withEntities(async (app) => {
        const member = await app.actor(UserRole.MEMBER);
        const empty = await app.call("GET", BASE, member);
        await seed(app, 3, { ipAddress: "10.9.9.9", after: { visible: "solo admin" } });
        const full = await app.call("GET", BASE, member);
        assert.equal(empty.status, 403);
        assert.deepEqual(full.body, empty.body);
        assert.doesNotMatch(JSON.stringify(full.body), /10\.9\.9\.9|solo admin|"total"|"data"|sequence/);
        assert.equal(errorCode(full), "forbidden");
    });
});

void test("R13: el orden de evaluacion es 401, 403 y 400", async () => {
    await withEntities(async (app) => {
        const member = await app.actor(UserRole.MEMBER);
        const global = await admin(app);
        assert.equal((await app.call("GET", `${BASE}?limit=0`)).status, 401);
        assert.equal((await app.call("GET", `${BASE}?limit=0`, member)).status, 403);
        assert.equal((await app.call("GET", `${BASE}?limit=0`, global)).status, 400);
        assert.equal((await app.call("GET", `${BASE}?limit=1`, global)).status, 200);
    });
});

void test("R11/R13: otros metodos dan 405 con Allow: GET, HEAD solo al admin; HEAD responde 200 sin cuerpo", async () => {
    await withEntities(async (app) => {
        const who = await admin(app);
        for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
            const reply = await app.call(method, BASE, who, method === "DELETE" ? undefined : {});
            assert.equal(reply.status, 405, method);
            assert.equal(reply.headers.get("allow"), "GET, HEAD", method);
        }
        assert.equal((await app.call("POST", BASE, undefined, {})).status, 401);
        const member = await app.actor(UserRole.MEMBER);
        assert.equal((await app.call("POST", BASE, member, {})).status, 403);
        assert.equal((await app.call("DELETE", BASE, member)).status, 403);
        const head = await app.send("HEAD", BASE, { token: who.token });
        assert.equal(head.status, 200);
        assert.equal(await head.text(), "");
        assert.equal((await app.send("HEAD", BASE, { token: member.token })).status, 403);
    });
});

void test("R11: no existe ruta de detalle: GET /bitacora/:id es 404 incluso para el admin", async () => {
    await withEntities(async (app) => {
        const who = await admin(app);
        const [entry] = await seed(app, 1);
        for (const id of [entry.id, randomUUID(), "x"]) {
            assert.equal((await app.call("GET", `${BASE}/${id}`, who)).status, 404, id);
            assert.equal((await app.call("DELETE", `${BASE}/${id}`, who)).status, 404, id);
        }
    });
});

void test("R14: /eventos sigue sin exponer ipAddress, before ni after aunque existan entradas de auditoria", async () => {
    await withEntities(async (app) => {
        const who = await admin(app);
        await seed(app, 1, { ipAddress: "10.9.9.9", before: { a: 1 }, after: { a: 2 } });
        const reply = await app.call("GET", "/api/v1/eventos", who);
        assert.equal(reply.status, 200);
        assert.doesNotMatch(JSON.stringify(reply.body), /ipAddress|"before"|"after"/);
    });
});

void test("R5: el listado es de solo lectura: no crea eventos ni entradas, ni siquiera con 400 o 403", async () => {
    await withEntities(async (app) => {
        const who = await admin(app);
        const member = await app.actor(UserRole.MEMBER);
        await seed(app, 2);
        const count = async () => (await allEntries(app.repos.auditLogRepository)).length;
        const before = [(await app.repos.eventRepository.readAfter(0, 100)).length, await count()];
        await app.call("GET", BASE, who);
        await app.call("GET", `${BASE}?foo=1`, who);
        await app.call("GET", BASE, member);
        // El 403 deja su propia entrada de seguridad, pero ningun evento ni entrada de dominio.
        assert.deepEqual([(await app.repos.eventRepository.readAfter(0, 100)).length, await count()], before);
    });
});

void test("R15: una entrada de seguridad usa las mismas 16 llaves con eventId, groupId, before y after nulos", async () => {
    await withEntities(async (app) => {
        const who = await admin(app);
        const actor = randomUUID();
        await app.repos.securityAuditRepository.append(
            makeSecurityEntry({
                action: "access.denied",
                actorId: actor,
                entityId: randomUUID(),
                reason: "not_owner_or_member",
                resource: "GET /api/v1/gastos/:id",
                subject: null,
                ipAddress: "10.1.1.1",
            }),
        );
        await app.repos.securityAuditRepository.append(makeSecurityEntry());
        const reply = await app.call("GET", `${BASE}?accion=access.denied`, who);
        assert.equal(reply.status, 200);
        const [item] = rows(reply.body);
        assert.deepEqual(Object.keys(item).sort(), DTO_KEYS);
        assert.deepEqual(
            [
                item.eventId,
                item.groupId,
                item.before,
                item.after,
                item.outcome,
                item.reason,
                item.resource,
                item.subject,
            ],
            [null, null, null, null, "denied", "not_owner_or_member", "GET /api/v1/gastos/:id", null],
        );
        assert.deepEqual([item.actorId, item.ipAddress, item.entity], [actor, "10.1.1.1", "access"]);
        const failed = rows((await app.call("GET", `${BASE}?accion=auth.login_failed`, who)).body)[0];
        assert.deepEqual(Object.keys(failed).sort(), DTO_KEYS);
        assert.deepEqual([failed.actorId, failed.entityId, failed.subject], [null, null, "0123456789abcdef"]);
    });
});

void test("R15: dominio y seguridad se mezclan ordenados por una sola sequence y total sale del conjunto filtrado", async () => {
    await withEntities(async (app) => {
        const who = await admin(app);
        await seed(app, 1);
        await app.repos.securityAuditRepository.append(makeSecurityEntry());
        await seed(app, 1);
        await app.repos.securityAuditRepository.append(makeSecurityEntry({ reason: "unknown_subject" }));
        const all = await app.call("GET", `${BASE}?order=asc`, who);
        assert.equal(all.body.total, 4);
        assert.deepEqual(
            rows(all.body).map((item) => item.sequence),
            [1, 2, 3, 4],
        );
        assert.deepEqual(
            rows(all.body).map((item) => item.outcome),
            ["success", "failure", "success", "failure"],
        );
        const failures = await app.call("GET", `${BASE}?resultado=failure&limit=1`, who);
        assert.deepEqual([failures.body.total, failures.body.totalPages, rows(failures.body).length], [2, 2, 1]);
        const successes = await app.call("GET", `${BASE}?resultado=success`, who);
        assert.equal(successes.body.total, 2);
    });
});

void test("R15: los filtros resultado, accion y entidad nuevos se combinan con actor, entidadId, from y to", async () => {
    await withEntities(async (app) => {
        const who = await admin(app);
        const actor = randomUUID();
        const entity = randomUUID();
        const at = (day: number) => new Date(Date.UTC(2026, 10, day));
        await app.repos.securityAuditRepository.append(
            makeSecurityEntry({
                action: "access.denied",
                actorId: actor,
                entityId: entity,
                reason: "insufficient_role",
                resource: "PUT /api/v1/gastos/:id",
                subject: null,
                occurredAt: at(5),
            }),
        );
        await app.repos.securityAuditRepository.append(makeSecurityEntry({ occurredAt: at(6), actorId: actor }));
        await app.repos.securityAuditRepository.append(
            makeSecurityEntry({ action: "auth.login_throttled", reason: "rate_limited", occurredAt: at(7) }),
        );
        const count = async (query: string) => (await app.call("GET", `${BASE}?${query}`, who)).body.total;
        assert.equal(await count("resultado=denied"), 1);
        assert.equal(await count("resultado=throttled"), 1);
        assert.equal(await count("resultado=suppressed"), 0);
        assert.equal(await count("entidad=access"), 1);
        assert.equal(await count("entidad=auth"), 2);
        assert.equal(await count("entidad=security"), 0);
        assert.equal(await count(`actor=${actor}`), 2);
        assert.equal(await count(`actor=${actor}&resultado=failure`), 1);
        assert.equal(await count(`entidadId=${entity}&accion=access.denied`), 1);
        assert.equal(await count(`from=${at(6).toISOString()}&to=${at(7).toISOString()}`), 1);
        assert.equal(await count(`from=${at(6).toISOString()}&resultado=denied`), 0);
    });
});

void test("R15: resultado, accion y entidad fuera de lista, repetidos o desconocidos dan 400 invalid_request con details", async () => {
    await withEntities(async (app) => {
        const who = await admin(app);
        for (const query of [
            "resultado=nope",
            "resultado=success&resultado=failure",
            "accion=auth.login_hacked",
            "entidad=other",
            "resultado=",
            "resultado=SUCCESS",
        ]) {
            const reply = await app.call("GET", `${BASE}?${query}`, who);
            assert.equal(reply.status, 400, query);
            assert.equal(errorCode(reply), "invalid_request", query);
            assert.ok(Array.isArray((reply.body.error as Record<string, unknown>).details), query);
        }
    });
});

void test("R16: miembro y lector reciben 403 con cuerpo identico aunque existan entradas de seguridad", async () => {
    await withEntities(async (app) => {
        const member = await app.actor(UserRole.MEMBER);
        const reader = await app.actor(UserRole.READER);
        const empty = await app.call("GET", BASE, member);
        await app.repos.securityAuditRepository.append(makeSecurityEntry());
        const full = await app.call("GET", BASE, reader);
        assert.equal(empty.status, 403);
        assert.deepEqual(full.body, empty.body);
        assert.doesNotMatch(JSON.stringify(full.body), /total|subject|sequence/);
    });
});

void test("R16: /eventos no incluye entradas de seguridad", async () => {
    await withEntities(async (app) => {
        const who = await admin(app);
        await app.repos.securityAuditRepository.append(makeSecurityEntry());
        const reply = await app.call("GET", "/api/v1/eventos", who);
        assert.equal(reply.status, 200);
        assert.equal(reply.body.total, 0);
    });
});
