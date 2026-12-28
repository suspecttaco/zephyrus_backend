import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { GroupRole, UserRole } from "../src/domain/enums.js";
import { allEvents, allRecords } from "./support/audit-log.js";
import { rows } from "./support/entities-support.js";
import type { Body } from "./support/entities-support.js";
import { FEEDBACK, withFeedbackWorld } from "./support/feedback-support.js";

const VALID = { type: "BUG", message: "Al guardar el gasto no pasa nada" };

const detailFields = (body: Body): string[] =>
    ((body.error as { details?: { field: string }[] }).details ?? []).map((detail) => detail.field);

void test("R1: cada rol envía y recibe solo el acuse, sin caché", () =>
    withFeedbackWorld(async ({ app, send }) => {
        for (const role of Object.values(UserRole)) {
            const actor = await app.actor(role);
            const reply = await send(actor, VALID);
            assert.equal(reply.status, 201, role);
            assert.equal(reply.headers.get("cache-control"), "no-store");
            assert.deepEqual(Object.keys(reply.body).sort(), ["createdAt", "id", "status", "type"]);
            assert.deepEqual([reply.body.type, reply.body.status], ["BUG", "NEW"]);
            const stored = await app.repos.feedbackRepository.findById(String(reply.body.id));
            assert.equal(stored?.userId, actor.user.id);
        }
    }));

void test("R2, R3: el cuerpo es estricto y el mensaje se normaliza antes de medir", () =>
    withFeedbackWorld(async ({ app, ana, send, admin, list }) => {
        const rejected: [unknown, string][] = [
            [{ message: VALID.message }, "type"],
            [{ type: "BUG" }, "message"],
            [{ ...VALID, type: "QUESTION" }, "type"],
            [{ ...VALID, userId: randomUUID() }, "userId"],
            [{ ...VALID, status: "RESOLVED" }, "status"],
            [{ ...VALID, userAgent: "x" }, "userAgent"],
            [{ ...VALID, message: "   123456789   " }, "message"],
            [{ ...VALID, message: "x".repeat(2001) }, "message"],
            [{ ...VALID, message: "texto con\u0000nulo" }, "message"],
            [{ ...VALID, message: "retorno\rsuelto aquí" }, "message"],
            [{ ...VALID, message: "campana \u0007 aquí" }, "message"],
            [{ ...VALID, message: 1234567890 }, "message"],
        ];
        for (const [body, field] of rejected) {
            const reply = await send(ana, body);
            assert.equal(reply.status, 400, JSON.stringify(body));
            assert.deepEqual(detailFields(reply.body), [field], JSON.stringify(body));
        }
        assert.equal((await app.repos.feedbackRepository.search({ page: 1, limit: 1 })).total, 0);

        const accepted = ["x".repeat(10), "x".repeat(2000), `  línea uno\r\nlínea\tdos  ${"y".repeat(5)}  `];
        for (const message of accepted) assert.equal((await send(ana, { ...VALID, message })).status, 201);
        const stored = rows((await list(admin, "order=asc")).body).map((row) => row.message);
        assert.deepEqual(stored.sort(), [...accepted.slice(0, 2), `línea uno\nlínea\tdos  ${"y".repeat(5)}`].sort());
        const exact = `${"x".repeat(1999)}\r\n`;
        assert.equal((await send(ana, { ...VALID, message: `x${exact}x` })).status, 400);
    }));

void test("R4, D4: pantalla, versión y tamaño se validan; el navegador sale de la cabecera recortado", () =>
    withFeedbackWorld(async ({ app, send, list, admin }) => {
        const invalid: Body[] = [
            { page: "cuentas" },
            { page: "/cuentas?token=1" },
            { page: "/cuentas#a" },
            { page: `/${"a".repeat(200)}` },
            { appVersion: "" },
            { appVersion: "1".repeat(21) },
            { appVersion: "2 beta" },
            { screenWidth: 0 },
            { screenWidth: 10_001 },
            { screenHeight: 1.5 },
            { screenHeight: "800" },
        ];
        const ana = await app.actor();
        for (const extra of invalid) {
            const reply = await send(ana, { ...VALID, ...extra });
            assert.equal(reply.status, 400, JSON.stringify(extra));
            assert.deepEqual(detailFields(reply.body), Object.keys(extra), JSON.stringify(extra));
        }
        const context = {
            page: `/${"a".repeat(199)}`,
            appVersion: "2.0.0-rc.1+5",
            screenWidth: 1,
            screenHeight: 10_000,
        };
        const agent = `Agente/1 ${"z".repeat(400)}`;
        assert.equal((await send(ana, { ...VALID, ...context }, { "user-agent": agent })).status, 201);
        assert.equal((await send(ana, VALID, { "user-agent": "" })).status, 201);
        const listed = rows((await list(admin)).body);
        const full = listed.find((row) => row.page !== null);
        const bare = listed.find((row) => row.page === null);
        assert.ok(full && bare);
        assert.deepEqual(
            [full.page, full.appVersion, full.screenWidth, full.screenHeight, full.userAgent],
            [context.page, context.appVersion, 1, 10_000, agent.slice(0, 300)],
        );
        assert.deepEqual(
            [bare.page, bare.appVersion, bare.screenWidth, bare.screenHeight, bare.userAgent],
            [null, null, null, null, null],
        );
    }));

void test("R5: el sexto envío responde 429 con Retry-After y los rechazados por validación no cuentan", () =>
    withFeedbackWorld(async ({ app, ana, send }) => {
        for (let index = 0; index < 8; index += 1) assert.equal((await send(ana, { type: "BUG" })).status, 400);
        for (let index = 0; index < 5; index += 1) assert.equal((await send(ana, VALID)).status, 201);
        const limited = await send(ana, VALID);
        assert.equal(limited.status, 429);
        assert.equal((limited.body.error as Body).code, "too_many_requests");
        const retry = Number(limited.headers.get("retry-after"));
        assert.ok(retry > 0 && retry <= 3600);
        assert.equal((await app.repos.feedbackRepository.search({ page: 1, limit: 1 })).total, 5);
    }));

void test("R6, R7: el administrador lista, filtra y pagina con el autor leído al consultar", () =>
    withFeedbackWorld(async ({ app, ana, admin, send, list, mark }) => {
        const ids: string[] = [];
        for (const type of ["BUG", "IDEA", "OTHER"]) {
            ids.push(String((await send(ana, { ...VALID, type })).body.id));
            await new Promise((resolve) => setTimeout(resolve, 5));
        }
        await mark(admin, ids[0], { status: "RESOLVED" });
        const renamed = await app.repos.userRepository.findById(ana.user.id);
        assert.ok(renamed);
        await app.repos.userRepository.save(renamed.withProfile({ name: "Nombre Nuevo" }));

        const all = await list(admin);
        assert.equal(all.status, 200);
        assert.equal(all.headers.get("cache-control"), "no-store");
        assert.deepEqual([all.body.page, all.body.limit, all.body.total, all.body.totalPages], [1, 20, 3, 1]);
        assert.deepEqual(
            rows(all.body).map((row) => row.id),
            [...ids].reverse(),
        );
        const [first] = rows(all.body);
        assert.deepEqual(Object.keys(first).sort(), [
            "appVersion",
            "author",
            "createdAt",
            "id",
            "message",
            "page",
            "screenHeight",
            "screenWidth",
            "status",
            "statusChangedAt",
            "type",
            "userAgent",
        ]);
        assert.deepEqual(first.author, { id: ana.user.id, name: "Nombre Nuevo", email: ana.user.email.toString() });
        const idsOf = async (query: string) => rows((await list(admin, query)).body).map((row) => row.id);
        assert.deepEqual(await idsOf("order=asc"), ids);
        assert.deepEqual(await idsOf("estado=RESOLVED"), [ids[0]]);
        assert.deepEqual(await idsOf("tipo=IDEA"), [ids[1]]);
        assert.deepEqual(await idsOf("estado=NEW&tipo=OTHER"), [ids[2]]);
        assert.deepEqual(await idsOf("limit=2&page=2"), [ids[0]]);
        const counter = await list(admin, "estado=NEW&limit=1");
        assert.equal(counter.body.total, 2);
        for (const query of ["estado=DONE", "tipo=x", "limit=0", "page=0", "order=up", "sortBy=type", "buscar=a"]) {
            assert.equal((await list(admin, query)).status, 400, query);
        }
    }));

void test("R8, R9: marca leído, resuelto y de vuelta a nuevo; repetir no cambia la fecha", () =>
    withFeedbackWorld(async ({ ana, admin, send, mark }) => {
        const id = String((await send(ana, VALID)).body.id);
        const read = await mark(admin, id, { status: "READ" });
        assert.deepEqual([read.status, read.body.status], [200, "READ"]);
        assert.equal(read.headers.get("cache-control"), "no-store");
        assert.equal((read.body.author as Body).id, ana.user.id);
        assert.ok(typeof read.body.statusChangedAt === "string");
        await new Promise((resolve) => setTimeout(resolve, 5));
        const same = await mark(admin, id, { status: "READ" });
        assert.equal(same.body.statusChangedAt, read.body.statusChangedAt);
        for (const status of ["RESOLVED", "NEW"]) {
            const reply = await mark(admin, id.toUpperCase(), { status });
            assert.deepEqual([reply.status, reply.body.status], [200, status]);
        }
        for (const body of [{}, { status: "DONE" }, { status: "READ", message: "x" }]) {
            assert.equal((await mark(admin, id, body)).status, 400, JSON.stringify(body));
        }
        for (const missing of [randomUUID(), "no-es-uuid"]) {
            assert.equal((await mark(admin, missing, { status: "READ" })).status, 404, missing);
        }
    }));

void test("R10: sin sesión 401; miembro, lector y administrador de hogar 403 antes que 400 o 404; 405 con Allow", () =>
    withFeedbackWorld(async ({ app, ana, admin, send, list, mark }) => {
        const id = String((await send(ana, VALID)).body.id);
        assert.equal((await send(undefined, VALID)).status, 401);
        assert.equal((await list(undefined)).status, 401);
        assert.equal((await mark(undefined, id, { status: "READ" })).status, 401);

        const householdAdmin = await app.actor(UserRole.MEMBER);
        const group = await app.seedGroup(householdAdmin.user, [[ana.user, GroupRole.MEMBER]]);
        const membership = await app.repos.groupMembershipRepository.find(group.id, householdAdmin.user.id);
        assert.equal(membership?.role, GroupRole.GROUP_ADMIN);
        const reader = await app.actor(UserRole.READER);
        for (const who of [ana, reader, householdAdmin]) {
            const denied = await list(who);
            assert.equal(denied.status, 403);
            assert.equal((denied.body.error as Body).code, "forbidden");
            assert.equal((await list(who, "estado=DONE")).status, 403);
            assert.equal((await mark(who, id, { status: "READ" })).status, 403);
            assert.equal((await mark(who, randomUUID(), {})).status, 403);
        }
        assert.equal((await app.repos.feedbackRepository.findById(id))?.status, "NEW");

        for (const method of ["GET", "DELETE"]) {
            assert.equal((await app.call(method, `${FEEDBACK}/${id}`, ana)).status, 403, method);
        }
        const undeclared = [
            { who: admin, method: "GET", path: `${FEEDBACK}/${id}`, allow: "PATCH" },
            { who: admin, method: "DELETE", path: `${FEEDBACK}/${id}`, allow: "PATCH" },
            { who: ana, method: "DELETE", path: FEEDBACK, allow: "GET, HEAD, POST" },
            { who: admin, method: "PUT", path: FEEDBACK, allow: "GET, HEAD, POST" },
        ];
        for (const { who, method, path, allow } of undeclared) {
            const reply = await app.call(method, path, who);
            assert.deepEqual([reply.status, reply.headers.get("allow")], [405, allow], `${method} ${path}`);
        }
        assert.equal((await app.call("POST", `${FEEDBACK}?x=1`, ana, VALID)).status, 400);
    }));

void test("R11: el texto y el navegador no llegan a logs, bitácora, eventos ni notificaciones", async (t) => {
    const lines: string[] = [];
    for (const method of ["log", "info", "warn", "error", "debug"] as const) {
        t.mock.method(console, method, (...parts: unknown[]) => {
            lines.push(parts.map(String).join(" "));
        });
    }
    const secret = "CENTINELA-comentario-7f3a";
    const agent = "CENTINELA-agente-91bc";
    await withFeedbackWorld(
        async ({ app, ana, admin, send, list, mark }) => {
            const id = String(
                (await send(ana, { ...VALID, message: `mensaje ${secret}` }, { "user-agent": agent })).body.id,
            );
            await send(ana, { ...VALID, message: `${secret}\u0000` });
            await list(admin);
            await mark(admin, id, { status: "READ" });
            const audit = await allRecords(app.repos.auditLogRepository);
            const events = await allEvents(app.repos.eventRepository);
            const inbox = await app.repos.notificationRepository.search({ userId: admin.user.id, page: 1, limit: 100 });
            assert.deepEqual([audit.length, events.length, inbox.total], [0, 0, 0]);
        },
        { requestLogging: true },
    );
    assert.ok(lines.some((line) => line.includes("/api/v1/comentarios")));
    for (const line of lines) assert.ok(!line.includes(secret) && !line.includes(agent), line);
});
