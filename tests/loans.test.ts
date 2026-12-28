import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { GroupRole } from "../src/domain/enums.js";
import { errorCode, rows } from "./support/entities-support.js";
import type { Body, Reply } from "./support/entities-support.js";
import { LOANS, withLoanWorld } from "./support/loan-http.js";

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

const detailFields = (reply: Reply): string[] =>
    [...new Set(((reply.body.error as Body).details as { field: string }[]).map((detail) => detail.field))].sort();

void test("R1: el 201 de alta trae la forma exacta, no-store y el prestamo existe en detalle y listado", async () => {
    await withLoanWorld(async (world) => {
        const reply = await world.create(world.beto);
        assert.equal(reply.status, 201);
        assert.equal(reply.headers.get("cache-control"), "no-store");
        assert.deepEqual(Object.keys(reply.body).sort(), [
            "amountInCents",
            "borrowerId",
            "createdAt",
            "createdBy",
            "date",
            "description",
            "groupId",
            "id",
            "lenderId",
            "remainingInCents",
            "settledAt",
            "settledBy",
            "status",
            "updatedAt",
        ]);
        assert.equal(reply.body.status, "ACTIVE");
        assert.equal(reply.body.amountInCents, 10000);
        assert.equal(reply.body.remainingInCents, 10000);
        assert.equal(reply.body.lenderId, world.beto.user.id);
        assert.equal(reply.body.borrowerId, world.carla.user.id);
        assert.equal(reply.body.createdBy, world.beto.user.id);
        assert.equal(reply.body.settledAt, null);
        assert.equal(reply.body.settledBy, null);
        assert.match(String(reply.body.date), ISO);
        assert.equal(reply.body.date, reply.body.createdAt);

        const id = String(reply.body.id);
        const detail = await world.get(world.carla, id);
        assert.equal(detail.status, 200);
        assert.deepEqual(detail.body, reply.body);
        assert.deepEqual(
            rows((await world.list(world.carla)).body).map((row) => row.id),
            [id],
        );
    });
});

void test("R1: no existen alias en ingles: /api/v1/loans responde 404", async () => {
    await withLoanWorld(async (world, app) => {
        const created = await world.loan();
        for (const path of [
            "/api/v1/loans",
            `/api/v1/loans/${String(created.id)}`,
            `/api/v1/loans/${String(created.id)}/liquidar`,
        ]) {
            assert.equal((await app.call("GET", path, world.beto)).status, 404, path);
            assert.equal((await app.call("POST", path, world.beto, {})).status, 404, path);
        }
    });
});

void test("R3: {} autenticado como miembro responde 400 con los cinco campos y sin 5xx", async () => {
    await withLoanWorld(async (world, app) => {
        const reply = await app.call("POST", LOANS, world.beto, {});
        assert.equal(reply.status, 400);
        assert.equal(errorCode(reply), "invalid_request");
        assert.deepEqual(detailFields(reply), ["amountInCents", "borrowerId", "description", "groupId", "lenderId"]);
    });
});

void test("R3: un caso por tipo de error nombra el campo y no escribe nada", async () => {
    await withLoanWorld(async (world) => {
        const cases: [Body, string][] = [
            [{ amountInCents: 0 }, "amountInCents"],
            [{ amountInCents: -1 }, "amountInCents"],
            [{ amountInCents: 1.5 }, "amountInCents"],
            [{ amountInCents: "100" }, "amountInCents"],
            [{ lenderId: "no-uuid" }, "lenderId"],
            [{ borrowerId: 3 }, "borrowerId"],
            [{ groupId: "x" }, "groupId"],
            [{ description: "" }, "description"],
            [{ description: "x".repeat(1001) }, "description"],
            [{ extra: 1 }, "extra"],
        ];
        for (const [change, field] of cases) {
            const reply = await world.create(world.beto, change);
            assert.equal(reply.status, 400, JSON.stringify(change));
            assert.deepEqual(detailFields(reply), [field]);
        }
        assert.equal(rows((await world.list(world.ana)).body).length, 0);
    });
});

void test("R2, R4: misma persona (mayusculas y minusculas), hogar inexistente y no miembros son 422", async () => {
    await withLoanWorld(async (world) => {
        const same = world.beto.user.id;
        for (const borrowerId of [same, same.toUpperCase()]) {
            const reply = await world.create(world.beto, { borrowerId });
            assert.equal(reply.status, 422);
            assert.equal(errorCode(reply), "unprocessable_entity");
        }
        assert.equal((await world.create(world.admin, { groupId: randomUUID() })).status, 403);
        assert.equal((await world.create(world.ana, { borrowerId: world.ajeno.user.id })).status, 422);
        assert.equal((await world.create(world.ana, { lenderId: world.ajeno.user.id })).status, 422);
        assert.equal(rows((await world.list(world.ana)).body).length, 0);
        assert.deepEqual(await world.balance(), []);
    });
});

void test("R4: 401 sin token, 403 al lector global, al lector del hogar, al ajeno y al miembro que no es parte", async () => {
    await withLoanWorld(async (world) => {
        assert.equal((await world.create(undefined)).status, 401);
        assert.equal((await world.create(world.lectorGlobal, {})).status, 403);
        assert.equal((await world.create(world.lector, { lenderId: world.lector.user.id })).status, 403);
        assert.equal((await world.create(world.ajeno)).status, 403);
        assert.equal((await world.create(world.ajeno, { groupId: randomUUID() })).status, 403);
        assert.equal(
            (await world.create(world.carla, { lenderId: world.beto.user.id, borrowerId: ana(world) })).status,
            403,
        );
    });
});

const ana = (world: { ana: { user: { id: string } } }): string => world.ana.user.id;

void test("R4: el administrador del hogar registra entre terceros; el del sistema ajeno no", async () => {
    await withLoanWorld(async (world) => {
        assert.equal((await world.create(world.ana)).status, 201);
        assert.equal((await world.create(world.admin)).status, 403);
    });
});

void test("R13: 405 con Allow en las cuatro rutas y PUT, PATCH y DELETE no existen", async () => {
    await withLoanWorld(async (world, app) => {
        const created = await world.loan();
        const id = String(created.id);
        const allowed: [string, string[]][] = [
            [LOANS, ["GET", "HEAD", "POST"]],
            [`${LOANS}/${id}`, ["GET", "HEAD"]],
            [`${LOANS}/${id}/liquidar`, ["POST"]],
            [`${LOANS}/${id}/abonos`, ["GET", "HEAD", "POST"]],
        ];
        for (const [path, methods] of allowed) {
            for (const method of ["PUT", "PATCH", "DELETE"].filter((candidate) => !methods.includes(candidate))) {
                const response = await app.send(method, path, { token: world.beto.token, body: {} });
                assert.equal(response.status, 405, `${method} ${path}`);
                assert.equal(response.headers.get("allow"), methods.join(", "));
                const body = (await response.json()) as Body;
                assert.equal((body.error as Body).code, "method_not_allowed");
            }
        }
        const get = await app.send("GET", `${LOANS}/${id}/liquidar`, { token: world.beto.token });
        assert.equal(get.status, 405);
        assert.equal(get.headers.get("allow"), "POST");
    });
});

void test("R13: todas las operaciones responden Cache-Control no-store", async () => {
    await withLoanWorld(async (world) => {
        const created = await world.loan();
        const id = String(created.id);
        const replies = [
            await world.get(world.beto, id),
            await world.list(world.beto),
            await world.pay(world.carla, id, 100),
            await world.payments(world.beto, id),
            await world.liquidate(world.beto, id),
        ];
        for (const reply of replies) assert.equal(reply.headers.get("cache-control"), "no-store");
    });
});

void test("R13: un cuerpo grande es 413 y una codificacion desconocida es 415", async () => {
    await withLoanWorld(
        async (world, app) => {
            const big = await app.send("POST", LOANS, {
                token: world.beto.token,
                rawBody: JSON.stringify({ ...world.loanBody(), description: "x".repeat(5000) }),
            });
            assert.equal(big.status, 413);
            const text = await fetch(`${app.baseURL}${LOANS}`, {
                method: "POST",
                headers: {
                    authorization: `Bearer ${world.beto.token}`,
                    "content-type": "application/json",
                    "content-encoding": "x-unknown",
                },
                body: JSON.stringify(world.loanBody()),
            });
            assert.equal(text.status, 415);
        },
        { bodyLimitBytes: 1024 },
    );
});

void test("R6, R3: liquidar acepta cuerpo ausente (con y sin Content-Type) y {}, y rechaza campos ajenos con 400", async () => {
    await withLoanWorld(async (world, app) => {
        const bare = async (token: string, id: string, headers: Record<string, string> = {}) =>
            fetch(`${app.baseURL}${LOANS}/${id}/liquidar`, {
                method: "POST",
                headers: { authorization: `Bearer ${token}`, ...headers },
            });
        const first = await world.loan();
        assert.equal((await bare(world.beto.token, String(first.id))).status, 200);
        const second = await world.loan();
        const json = await bare(world.beto.token, String(second.id), { "content-type": "application/json" });
        assert.equal(json.status, 200);
        const third = await world.loan();
        assert.equal((await world.liquidate(world.beto, String(third.id), {})).status, 200);
        const fourth = await world.loan();
        const extra = await world.liquidate(world.beto, String(fourth.id), { amountInCents: 1 });
        assert.equal(extra.status, 400);
        assert.deepEqual(detailFields(extra), ["amountInCents"]);
        assert.equal((await world.get(world.beto, String(fourth.id))).body.status, "ACTIVE");
    });
});

void test("R6, R7: liquidar devuelve 200 con el prestamo PAID y la segunda vez es 409 sin tocar nada", async () => {
    await withLoanWorld(async (world) => {
        const created = await world.loan({ amountInCents: 5000 });
        const id = String(created.id);
        const done = await world.liquidate(world.beto, id);
        assert.equal(done.status, 200);
        assert.equal(done.body.status, "PAID");
        assert.equal(done.body.remainingInCents, 0);
        assert.equal(done.body.settledBy, world.beto.user.id);
        assert.match(String(done.body.settledAt), ISO);
        assert.deepEqual((await world.get(world.beto, id)).body, done.body);

        const again = await world.liquidate(world.beto, id);
        assert.equal(again.status, 409);
        assert.equal(errorCode(again), "conflict");
        assert.deepEqual((await world.get(world.beto, id)).body, done.body);
        assert.deepEqual(await world.balance(), []);
    });
});

void test("R8: liquidar es 403 para el prestatario, el lector y ajenos, y 401, 403 y 404 en los casos de id", async () => {
    await withLoanWorld(async (world) => {
        const created = await world.loan();
        const id = String(created.id);
        assert.equal((await world.liquidate(undefined, id)).status, 401);
        for (const actor of [world.carla, world.lector, world.ajeno, world.lectorGlobal]) {
            assert.equal((await world.liquidate(actor, id)).status, 403);
        }
        for (const phantom of [randomUUID(), "no-es-uuid"]) {
            assert.equal((await world.liquidate(world.beto, phantom)).status, 403);
            assert.equal((await world.liquidate(world.ajeno, phantom)).status, 403);
            assert.equal((await world.liquidate(world.admin, phantom)).status, 403);
        }
        assert.equal((await world.get(world.beto, id)).body.status, "ACTIVE");
        assert.equal((await world.liquidate(world.ana, id)).status, 200);
    });
});

void test("R21: abono parcial y total: 201 con el abono, saldo y estado, y el detalle es coherente", async () => {
    await withLoanWorld(async (world) => {
        const created = await world.loan({ amountInCents: 10000 });
        const id = String(created.id);
        const partial = await world.pay(world.carla, id, 4000);
        assert.equal(partial.status, 201);
        assert.equal(partial.headers.get("cache-control"), "no-store");
        assert.deepEqual(Object.keys(partial.body).sort(), [
            "amountInCents",
            "createdAt",
            "groupId",
            "id",
            "loanId",
            "loanStatus",
            "paidBy",
            "remainingAfterInCents",
            "remainingInCents",
        ]);
        assert.equal(partial.body.loanId, id);
        assert.equal(partial.body.amountInCents, 4000);
        assert.equal(partial.body.paidBy, world.carla.user.id);
        assert.equal(partial.body.remainingInCents, 6000);
        assert.equal(partial.body.remainingAfterInCents, 6000);
        assert.equal(partial.body.loanStatus, "ACTIVE");
        const detail = (await world.get(world.beto, id)).body;
        assert.equal(detail.remainingInCents, 6000);
        assert.equal(detail.status, "ACTIVE");

        const total = await world.pay(world.carla, id, 6000);
        assert.equal(total.status, 201);
        assert.equal(total.body.remainingInCents, 0);
        assert.equal(total.body.loanStatus, "PAID");
        const settled = (await world.get(world.beto, id)).body;
        assert.equal(settled.status, "PAID");
        assert.equal(settled.settledBy, world.carla.user.id);
        assert.match(String(settled.settledAt), ISO);
    });
});

void test("R22: exceso por un centavo y abono sobre un prestamo liquidado dan 409; montos invalidos dan 400", async () => {
    await withLoanWorld(async (world) => {
        const created = await world.loan({ amountInCents: 10000 });
        const id = String(created.id);
        const over = await world.pay(world.carla, id, 10001);
        assert.equal(over.status, 409);
        assert.equal(errorCode(over), "conflict");
        assert.equal((await world.pay(world.carla, id, 10000)).status, 201);
        assert.equal((await world.pay(world.carla, id, 1)).status, 409);

        const other = await world.loan();
        const otherId = String(other.id);
        assert.equal((await world.liquidate(world.beto, otherId)).status, 200);
        assert.equal((await world.pay(world.carla, otherId, 1)).status, 409);

        const live = String((await world.loan()).id);
        for (const amount of [0, -1, 1.5, "10", null]) {
            const reply = await world.pay(world.carla, live, amount);
            assert.equal(reply.status, 400, String(amount));
            assert.deepEqual(detailFields(reply), ["amountInCents"]);
        }
        const empty = await world.app.call("POST", `${LOANS}/${live}/abonos`, world.carla, {});
        assert.equal(empty.status, 400);
        const extra = await world.app.call("POST", `${LOANS}/${live}/abonos`, world.carla, { amountInCents: 1, x: 1 });
        assert.deepEqual(detailFields(extra), ["x"]);
        assert.equal((await world.get(world.beto, live)).body.remainingInCents, 10000);
    });
});

void test("R23: abonan el prestatario, el administrador del hogar; el prestamista, el lector y ajenos no", async () => {
    await withLoanWorld(async (world) => {
        const id = String((await world.loan()).id);
        assert.equal((await world.pay(undefined, id, 100)).status, 401);
        for (const actor of [world.beto, world.lector, world.ajeno, world.lectorGlobal]) {
            assert.equal((await world.pay(actor, id, 100)).status, 403);
        }
        for (const phantom of [randomUUID(), "no-es-uuid"]) {
            assert.equal((await world.pay(world.carla, phantom, 100)).status, 403);
            assert.equal((await world.pay(world.admin, phantom, 100)).status, 403);
        }
        assert.equal((await world.pay(world.admin, id, 100)).status, 403);
        for (const actor of [world.carla, world.ana]) {
            assert.equal((await world.pay(actor, id, 100)).status, 201);
        }
        assert.equal((await world.get(world.beto, id)).body.remainingInCents, 9800);
    });
});

void test("R10: el listado filtra por estado, prestamista y prestatario, ordena y pagina con el envelope", async () => {
    await withLoanWorld(async (world) => {
        const first = String((await world.loan({ amountInCents: 300 })).id);
        const second = String((await world.loan({ amountInCents: 100 })).id);
        const third = String(
            (
                await world.create(world.carla, {
                    lenderId: world.carla.user.id,
                    borrowerId: world.beto.user.id,
                    amountInCents: 200,
                })
            ).body.id,
        );
        await world.liquidate(world.beto, first);

        const ids = async (query = "") => rows((await world.list(world.ana, query)).body).map((row) => row.id);
        assert.deepEqual(await ids(), [third, second, first]);
        assert.deepEqual(await ids("estado=PAID"), [first]);
        assert.deepEqual(await ids("estado=ACTIVE"), [third, second]);
        assert.deepEqual(await ids(`lenderId=${world.carla.user.id}`), [third]);
        assert.deepEqual(await ids(`borrowerId=${world.carla.user.id}`), [second, first]);
        assert.deepEqual(await ids("sortBy=amountInCents&order=asc"), [second, third, first]);
        const page = await world.list(world.ana, "page=2&limit=2&sortBy=amountInCents&order=asc");
        assert.equal(page.status, 200);
        assert.equal(page.body.page, 2);
        assert.equal(page.body.limit, 2);
        assert.equal(page.body.total, 3);
        assert.deepEqual(
            rows(page.body).map((row) => row.id),
            [first],
        );
        assert.equal((await world.list(world.admin)).status, 403);
        for (const actor of [world.lector, world.beto]) {
            assert.equal((await world.list(actor)).status, 200);
        }
    });
});

void test("R10: grupo ausente o invalido y parametros desconocidos son 400; ajeno 403; hogar eliminado 404", async () => {
    await withLoanWorld(async (world, app) => {
        for (const query of [
            "",
            "?grupo=x",
            `?grupo=${world.group.id}&otro=1`,
            `?grupo=${world.group.id}&estado=OPEN`,
        ]) {
            const reply = await app.call("GET", `${LOANS}${query}`, world.beto);
            assert.equal(reply.status, 400, query);
        }
        assert.equal((await world.list(world.ajeno)).status, 403);
        const missing = await app.call("GET", `${LOANS}?grupo=${randomUUID()}`, world.ajeno);
        assert.equal(missing.status, 403);
        assert.equal((await world.list(undefined)).status, 401);
        const empty = await app.seedGroup(world.ana.user, [[world.beto.user, GroupRole.MEMBER]]);
        const removal = await app.call("DELETE", `/api/v1/grupohogares/${empty.id}`, world.ana);
        assert.equal(removal.status, 204);
        const removed = await app.call("GET", `${LOANS}?grupo=${empty.id}`, world.beto);
        assert.equal(removed.status, 404);
    });
});

void test("R10: el listado nunca incluye prestamos de otro hogar y el detalle ajeno es 403", async () => {
    await withLoanWorld(async (world, app) => {
        const mine = String((await world.loan()).id);
        const other = await app.seedGroup(world.ajeno.user, []);
        const foreign = await app.call("POST", LOANS, world.ajeno, {
            groupId: other.id,
            lenderId: world.ajeno.user.id,
            borrowerId: world.ana.user.id,
            amountInCents: 100,
            description: "otro hogar",
        });
        assert.equal(foreign.status, 422);
        assert.deepEqual(
            rows((await world.list(world.beto)).body).map((row) => row.id),
            [mine],
        );
        assert.equal((await world.get(world.ajeno, mine)).status, 403);
        assert.equal((await world.get(world.ajeno, randomUUID())).status, 403);
        assert.equal((await world.get(world.admin, randomUUID())).status, 403);
        assert.equal((await world.get(undefined, mine)).status, 401);
        assert.equal((await world.get(world.lector, mine)).status, 200);
    });
});

void test("R26: el listado de abonos pagina, ordena y respeta roles y parametros", async () => {
    await withLoanWorld(async (world) => {
        const id = String((await world.loan({ amountInCents: 100000 })).id);
        const paid: string[] = [];
        for (const amount of [300, 100, 300, 200])
            paid.push(String((await world.pay(world.carla, id, amount)).body.id));
        const all = await world.payments(world.lector, id);
        assert.equal(all.status, 200);
        assert.equal(all.body.total, 4);
        assert.deepEqual(
            rows(all.body).map((row) => row.id),
            [...paid].reverse(),
        );
        assert.deepEqual(Object.keys(rows(all.body)[0]).sort(), [
            "amountInCents",
            "createdAt",
            "groupId",
            "id",
            "loanId",
            "paidBy",
            "remainingAfterInCents",
        ]);
        const byAmount = await world.payments(world.beto, id, "sortBy=amountInCents&order=desc&limit=2");
        assert.deepEqual(
            rows(byAmount.body).map((row) => row.id),
            [paid[2], paid[0]],
        );
        const second = await world.payments(world.beto, id, "page=2&limit=3&sortBy=createdAt&order=asc");
        assert.deepEqual(
            rows(second.body).map((row) => row.id),
            [paid[3]],
        );
        assert.equal((await world.payments(world.beto, id, "sortBy=status")).status, 400);
        assert.equal((await world.payments(world.beto, id, "grupo=x")).status, 400);
        assert.equal((await world.payments(world.ajeno, id)).status, 403);
        assert.equal((await world.payments(world.ajeno, randomUUID())).status, 403);
        assert.equal((await world.payments(world.admin, randomUUID())).status, 403);
        assert.equal((await world.payments(undefined, id)).status, 401);
        assert.equal((await world.payments(world.admin, id)).status, 403);

        const other = String((await world.loan()).id);
        assert.equal((await world.payments(world.beto, other)).body.total, 0);
    });
});
