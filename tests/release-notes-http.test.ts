import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { UserRole } from "../src/domain/enums.js";
import { WriteQuota } from "../src/application/write-quota.js";
import { MemoryLoginAttemptStore } from "../src/application/memory-login-attempt-store.js";
import { rows } from "./support/entities-support.js";
import { MANAGED, NOTES, withReleaseNoteWorld } from "./support/release-note-support.js";

const detailsOf = (body: Record<string, unknown>) =>
    (body.error as { details?: { field: string; reason?: string }[] }).details ?? [];

const EVERY_ROUTE: [string, string][] = [
    ["GET", NOTES],
    ["GET", `${NOTES}/pendientes`],
    ["PUT", `${NOTES}/vista`],
    ["GET", MANAGED],
    ["POST", MANAGED],
    ["PATCH", `${MANAGED}/${randomUUID()}`],
    ["DELETE", `${MANAGED}/${randomUUID()}`],
];

const bodyOf = (method: string): unknown => (method === "GET" || method === "DELETE" ? undefined : {});

void test("R14: sin sesión responde 401 en las siete operaciones, con no-store", () =>
    withReleaseNoteWorld(async (_world, app) => {
        for (const [method, path] of EVERY_ROUTE) {
            const reply = await app.call(method, path, undefined, bodyOf(method));
            assert.equal(reply.status, 401, `${method} ${path}`);
            assert.equal(reply.headers.get("cache-control"), "no-store", `${method} ${path}`);
        }
    }));

void test("R14: quien no administra recibe 403 en gestión antes que 400, 404, 405 o 409", () =>
    withReleaseNoteWorld(async ({ actorSince, publish }, app) => {
        const id = await publish("2027-01-05", "Publicada");
        for (const role of [UserRole.MEMBER, UserRole.READER]) {
            const who = await actorSince("2027-01-01T00:00:00.000Z", role);
            const attempts: [string, string, unknown?][] = [
                ["GET", `${MANAGED}?limit=0`],
                ["POST", MANAGED, { date: "mal" }],
                ["POST", MANAGED, { date: "2027-01-05", text: "Ocupada" }],
                ["PATCH", `${MANAGED}/${randomUUID()}`, { text: "x" }],
                ["DELETE", `${MANAGED}/${id}`],
                ["PUT", MANAGED, {}],
                ["GET", `${MANAGED}/${id}`],
            ];
            for (const [method, path, body] of attempts) {
                const reply = await app.call(method, path, who, body);
                assert.equal(reply.status, 403, `${role} ${method} ${path}`);
                assert.equal(reply.headers.get("cache-control"), "no-store");
            }
        }
    }));

void test("R14: un método no declarado responde 405 con Allow", () =>
    withReleaseNoteWorld(async ({ ana, admin }, app) => {
        const cases: [string, string, string, typeof ana][] = [
            ["POST", NOTES, "GET, HEAD", ana],
            ["DELETE", `${NOTES}/pendientes`, "GET, HEAD", ana],
            ["GET", `${NOTES}/vista`, "PUT", ana],
            ["PUT", MANAGED, "GET, HEAD, POST", admin],
            ["GET", `${MANAGED}/${randomUUID()}`, "PATCH, DELETE", admin],
        ];
        for (const [method, path, allow, who] of cases) {
            const reply = await app.call(method, path, who, bodyOf(method));
            assert.equal(reply.status, 405, `${method} ${path}`);
            assert.equal(reply.headers.get("allow"), allow);
            assert.equal(reply.headers.get("cache-control"), "no-store");
        }
    }));

void test("R1: el alta responde 201 en borrador y valida campos ausentes, inválidos o desconocidos", () =>
    withReleaseNoteWorld(async ({ admin, create, clock }) => {
        const created = await create(admin, { date: "2027-01-05", text: "  Uno\r\n- dos  " });
        assert.equal(created.status, 201);
        assert.equal(created.headers.get("cache-control"), "no-store");
        assert.deepEqual(created.body, {
            id: created.body.id,
            date: "2027-01-05",
            text: "Uno\n- dos",
            status: "DRAFT",
            announce: true,
            createdAt: clock.at.toISOString(),
            updatedAt: clock.at.toISOString(),
            firstPublishedAt: null,
        });
        const invalid: [Record<string, unknown>, string][] = [
            [{ text: "x" }, "date"],
            [{ date: "2027-01-06" }, "text"],
            [{ date: "2027-02-30", text: "x" }, "date"],
            [{ date: "0000-01-01", text: "x" }, "date"],
            [{ date: "2027-01-06T00:00:00Z", text: "x" }, "date"],
            [{ date: "2027-01-06", text: "x", announce: "si" }, "announce"],
            [{ date: "2027-01-06", text: "x", status: "PUBLISHED" }, "status"],
            [{ date: "2027-01-06", text: "x", id: randomUUID() }, "id"],
            [{ date: "2027-01-06", text: "x", version: "2.0.0" }, "version"],
        ];
        for (const [body, field] of invalid) {
            const reply = await create(admin, body);
            assert.equal(reply.status, 400, JSON.stringify(body));
            assert.equal((reply.body.error as { code: string }).code, "invalid_request");
            assert.deepEqual(
                detailsOf(reply.body).map((detail) => detail.field),
                [field],
                JSON.stringify(body),
            );
        }
    }));

void test("R3: el texto se mide tras normalizar, admite salto y tabulador y rechaza otros controles", () =>
    withReleaseNoteWorld(async ({ admin, create }) => {
        const html = "<script>alert(1)</script> **negrita**\n\tcon tabulador";
        const stored = await create(admin, { date: "2027-01-01", text: html });
        assert.equal(stored.body.text, html);
        const longest = await create(admin, { date: "2027-01-02", text: `  ${"a\r\n".repeat(2000)}  ` });
        assert.equal(longest.status, 201);
        assert.equal(String(longest.body.text).length, 3999);
        const exact = await create(admin, { date: "2027-01-03", text: "a".repeat(4000) });
        assert.equal(exact.status, 201);
        for (const text of ["", "   \r\n ", "a".repeat(4001), "a\u0000b", "a\rb", "a\u001bb", "a\u007fb", "a\u009fb"]) {
            const reply = await create(admin, { date: "2027-01-04", text });
            assert.equal(reply.status, 400, JSON.stringify(text.slice(0, 10)));
        }
    }));

void test("R9: los borradores no aparecen en ningún dato, total ni error de las rutas de usuario", () =>
    withReleaseNoteWorld(async ({ ana, admin, actorSince, create, history, pending, publish }) => {
        await create(admin, { date: "2027-01-07", text: "BORRADOR" });
        await publish("2027-01-05", "Con aviso");
        await publish("2026-12-01", "Sin aviso y anterior a la cuenta", { announce: false });
        const reader = await actorSince("2027-01-01T00:00:00.000Z", UserRole.READER);
        for (const who of [ana, reader, admin]) {
            const page = await history(who);
            assert.equal(page.status, 200);
            assert.equal(page.headers.get("cache-control"), "no-store");
            assert.deepEqual(page.body, {
                data: [
                    { date: "2027-01-05", text: "Con aviso" },
                    { date: "2026-12-01", text: "Sin aviso y anterior a la cuenta" },
                ],
                page: 1,
                limit: page.body.limit,
                total: 2,
                totalPages: 1,
            });
            assert.doesNotMatch(JSON.stringify((await pending(who)).body), /BORRADOR|Sin aviso/);
        }
        assert.deepEqual(
            rows((await history(ana, "order=asc&limit=1")).body).map((row) => row.date),
            ["2026-12-01"],
        );
        for (const query of ["estado=DRAFT", "status=DRAFT", "version=2.0.0", "limit=0"]) {
            const reply = await history(ana, query);
            assert.equal(reply.status, 400, query);
            assert.doesNotMatch(JSON.stringify(reply.body), /BORRADOR/);
        }
    }));

void test("R5: gestión lista borradores y publicadas por fecha, con filtro y paginación", () =>
    withReleaseNoteWorld(async ({ admin, create, managed, publish }) => {
        await create(admin, { date: "2027-01-07", text: "Borrador" });
        await publish("2027-01-05", "Publicada");
        const dates = async (query: string) => rows((await managed(admin, query)).body).map((row) => row.date);
        assert.deepEqual(await dates(""), ["2027-01-07", "2027-01-05"]);
        assert.deepEqual(await dates("order=asc"), ["2027-01-05", "2027-01-07"]);
        assert.deepEqual(await dates("estado=DRAFT"), ["2027-01-07"]);
        assert.deepEqual(await dates("estado=PUBLISHED"), ["2027-01-05"]);
        const page = await managed(admin, "page=2&limit=1");
        assert.deepEqual([page.body.page, page.body.limit, page.body.total, page.body.totalPages], [2, 1, 2, 2]);
        assert.equal((await managed(admin, "estado=ARCHIVED")).status, 400);
        assert.equal((await managed(admin, "sortBy=version")).status, 400);
    }));

void test("R4, R6, R7, R8: corregir, publicar, retirar y borrar con sus conflictos", () =>
    withReleaseNoteWorld(async ({ admin, create, update, remove, clock }) => {
        const first = await create(admin, { date: "2027-01-05", text: "Uno" });
        const id = String(first.body.id);
        const other = String((await create(admin, { date: "2027-01-06", text: "Dos" })).body.id);

        const taken = await create(admin, { date: "2027-01-05", text: "Repetida" });
        assert.equal(taken.status, 409);
        assert.equal((taken.body.error as { code: string }).code, "conflict");
        assert.deepEqual(
            detailsOf(taken.body).map(({ field, reason }) => [field, reason]),
            [["date", "date_taken"]],
        );
        assert.equal((await update(admin, other, { date: "2027-01-05" })).status, 409);

        for (const body of [{}, { version: "2" }, { status: "ARCHIVED" }, { text: "" }]) {
            assert.equal((await update(admin, id, body)).status, 400, JSON.stringify(body));
        }

        const published = await update(admin, id, { status: "PUBLISHED" });
        assert.equal(published.status, 200);
        const firstPublishedAt = clock.at.toISOString();
        assert.equal(published.body.firstPublishedAt, firstPublishedAt);
        assert.equal((await create(admin, { date: "2027-01-05", text: "Segunda" })).status, 409);

        clock.at = new Date(clock.at.getTime() + 3_600_000);
        const unchanged = await update(admin, id, { text: "Uno", status: "PUBLISHED" });
        assert.equal(unchanged.body.updatedAt, firstPublishedAt);

        const locked = await update(admin, id, { announce: false });
        assert.equal(locked.status, 409);
        assert.deepEqual(
            detailsOf(locked.body).map(({ field, reason }) => [field, reason]),
            [["announce", "announce_locked"]],
        );

        const deleted = await remove(admin, id);
        assert.equal(deleted.status, 409);
        assert.deepEqual(
            detailsOf(deleted.body).map(({ field, reason }) => [field, reason]),
            [["status", "published"]],
        );

        const withdrawn = await update(admin, id, { status: "DRAFT", text: "Retirada" });
        assert.deepEqual(
            [withdrawn.body.status, withdrawn.body.text, withdrawn.body.firstPublishedAt],
            ["DRAFT", "Retirada", firstPublishedAt],
        );
        assert.equal((await remove(admin, id)).status, 204);
        for (const missing of [id, randomUUID(), "no-es-uuid"]) {
            assert.equal((await remove(admin, missing)).status, 404, missing);
            assert.equal((await update(admin, missing, { text: "x" })).status, 404, missing);
        }
    }));

void test("R10, R11: pendientes y marca de vista por HTTP", () =>
    withReleaseNoteWorld(async ({ ana, pending, seen, publish, clock }) => {
        assert.deepEqual((await pending(ana)).body, { data: [], through: null });
        await publish("2027-01-05", "Nueva");
        const waiting = await pending(ana);
        assert.equal(waiting.headers.get("cache-control"), "no-store");
        const through = clock.at.toISOString();
        assert.deepEqual(waiting.body, { data: [{ date: "2027-01-05", text: "Nueva" }], through });

        const future = new Date(clock.at.getTime() + 1_000).toISOString();
        const invalid = [
            {},
            { through: "ayer" },
            { through: "2027-01-05" },
            { through: "2027-01-05T10:00:00-06:00" },
            { through: future },
            { through, userId: ana.user.id },
        ];
        for (const body of invalid) assert.equal((await seen(ana, body)).status, 400, JSON.stringify(body));
        assert.equal((await pending(ana)).body.through, through);

        const marked = await seen(ana, { through });
        assert.equal(marked.status, 204);
        assert.equal(marked.headers.get("cache-control"), "no-store");
        assert.equal((await seen(ana, { through })).status, 204);
        assert.equal((await seen(ana, { through: "2027-01-01T00:00:00Z" })).status, 204);
        assert.deepEqual((await pending(ana)).body, { data: [], through: null });
    }));

void test("R15: marcar vista no consume el cupo diario de escrituras y la gestión sí", () => {
    const writeQuota = new WriteQuota(new MemoryLoginAttemptStore(), 2);
    return withReleaseNoteWorld(
        async ({ admin, create, seen }) => {
            for (let index = 0; index < 5; index += 1) {
                assert.equal((await seen(admin, { through: "2027-01-01T00:00:00Z" })).status, 204);
            }
            assert.equal((await create(admin, { date: "2027-01-01", text: "a" })).status, 201);
            assert.equal((await create(admin, { date: "2027-01-02", text: "b" })).status, 201);
            const limited = await create(admin, { date: "2027-01-03", text: "c" });
            assert.equal(limited.status, 429);
            assert.equal((limited.body.error as { code: string }).code, "write_quota_exceeded");
            assert.equal(limited.headers.get("cache-control"), "no-store");
            assert.equal((await seen(admin, { through: "2027-01-01T00:00:00Z" })).status, 204);
        },
        { writeQuota },
    );
});
