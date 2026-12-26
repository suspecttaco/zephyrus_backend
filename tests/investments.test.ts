import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { errorCode, rows } from "./support/entities-support.js";
import type { Body, Reply } from "./support/entities-support.js";
import { INVESTMENTS, withInvestmentWorld } from "./support/investment-http.js";

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

const detailFields = (reply: Reply): string[] =>
    [...new Set(((reply.body.error as Body).details as { field: string }[]).map((detail) => detail.field))].sort();

void test("R1: el 201 de alta trae la forma exacta, no-store y la inversion existe en detalle y listado", async () => {
    await withInvestmentWorld(async (world) => {
        const reply = await world.create(world.ana, { name: "  Fondo  ", expectedReturn: 8.25 });
        assert.equal(reply.status, 201);
        assert.equal(reply.headers.get("cache-control"), "no-store");
        assert.deepEqual(Object.keys(reply.body).sort(), [
            "createdAt",
            "createdBy",
            "date",
            "expectedReturn",
            "groupId",
            "id",
            "investedInCents",
            "name",
            "status",
            "totalReturnInCents",
            "updatedAt",
        ]);
        assert.equal(reply.body.name, "Fondo");
        assert.equal(reply.body.status, "ACTIVE");
        assert.equal(reply.body.expectedReturn, 8.25);
        assert.equal(reply.body.investedInCents, 0);
        assert.equal(reply.body.totalReturnInCents, 0);
        assert.equal(reply.body.createdBy, world.ana.user.id);
        assert.equal(reply.body.groupId, world.group.id);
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
        assert.equal((await world.create(world.ana)).body.expectedReturn, null);
    });
});

void test("R1: no existen alias en ingles: /api/v1/investments responde 404", async () => {
    await withInvestmentWorld(async (world, app) => {
        const created = await world.investment();
        for (const path of [
            "/api/v1/investments",
            `/api/v1/investments/${String(created.id)}`,
            `/api/v1/investments/${String(created.id)}/aportes`,
            `/api/v1/investments/${String(created.id)}/rendimientos`,
        ]) {
            assert.equal((await app.call("GET", path, world.ana)).status, 404, path);
            assert.equal((await app.call("POST", path, world.ana, {})).status, 404, path);
        }
    });
});

void test("R3: {} autenticado como administrador responde 400 con groupId y name y sin 5xx", async () => {
    await withInvestmentWorld(async (world, app) => {
        const reply = await app.call("POST", INVESTMENTS, world.ana, {});
        assert.equal(reply.status, 400);
        assert.equal(errorCode(reply), "invalid_request");
        assert.deepEqual(detailFields(reply), ["groupId", "name"]);
    });
});

void test("R3: cada tipo de error del alta nombra su campo y no escribe nada", async () => {
    await withInvestmentWorld(async (world) => {
        const cases: [Body, string][] = [
            [{ name: "" }, "name"],
            [{ name: "x".repeat(121) }, "name"],
            [{ name: 5 }, "name"],
            [{ groupId: "x" }, "groupId"],
            [{ expectedReturn: -1 }, "expectedReturn"],
            [{ expectedReturn: 1001 }, "expectedReturn"],
            [{ expectedReturn: 1.234 }, "expectedReturn"],
            [{ expectedReturn: "NaN" }, "expectedReturn"],
            [{ extra: 1 }, "extra"],
        ];
        for (const [change, field] of cases) {
            const reply = await world.create(world.ana, change);
            assert.equal(reply.status, 400, JSON.stringify(change));
            assert.deepEqual(detailFields(reply), [field]);
        }
        assert.equal(rows((await world.list(world.ana)).body).length, 0);
    });
});

void test("R2: 401 sin token, 403 al lector global, al miembro sin rol de administrador, al lector y al ajeno", async () => {
    await withInvestmentWorld(async (world) => {
        assert.equal((await world.create(undefined)).status, 401);
        assert.equal((await world.create(world.lectorGlobal, {})).status, 403);
        for (const who of [world.beto, world.lector, world.ajeno]) {
            assert.equal((await world.create(who)).status, 403);
        }
        assert.equal((await world.create(world.ajeno, { groupId: randomUUID() })).status, 403);
        assert.equal((await world.create(world.beto, { groupId: randomUUID() })).status, 403);
        assert.equal(rows((await world.list(world.ana)).body).length, 0);
    });
});

void test("R2: el administrador del hogar y el global crean; el hogar inexistente es 422 para el global", async () => {
    await withInvestmentWorld(async (world) => {
        assert.equal((await world.create(world.ana)).status, 201);
        const global = await world.create(world.admin);
        assert.equal(global.status, 201);
        assert.equal(global.body.createdBy, world.admin.user.id);
        const missing = await world.create(world.admin, { groupId: randomUUID() });
        assert.equal(missing.status, 422);
        assert.equal(errorCode(missing), "unprocessable_entity");
    });
});

void test("R5, R6: el aporte devuelve 201 con la forma exacta, descuenta la cuenta y no revela cuenta ni movimiento", async () => {
    await withInvestmentWorld(async (world) => {
        const created = await world.investment();
        const id = String(created.id);
        const account = await world.account(world.beto, 10000);
        const reply = await world.contribute(world.beto, id, { accountId: account.id, amountInCents: 2500 });
        assert.equal(reply.status, 201);
        assert.equal(reply.headers.get("cache-control"), "no-store");
        assert.deepEqual(Object.keys(reply.body).sort(), [
            "amountInCents",
            "createdAt",
            "groupId",
            "id",
            "investedInCents",
            "investmentId",
            "userId",
        ]);
        assert.equal(reply.body.amountInCents, 2500);
        assert.equal(reply.body.investedInCents, 2500);
        assert.equal(reply.body.userId, world.beto.user.id);
        assert.equal(reply.body.investmentId, id);
        assert.match(String(reply.body.createdAt), ISO);

        assert.equal(await world.balance(world.beto, account.id), 7500);
        const movements = await world.app.call("GET", `/api/v1/cuentas/${account.id}/movimientos`, world.beto);
        const aporte = (movements.body as unknown as { data: Body[] }).data.find(
            (row) => row.description === "Aporte a inversión: Fondo",
        );
        assert.ok(aporte);
        assert.equal(aporte.type, "EXPENSE");
        assert.equal(aporte.amountInCents, 2500);

        const detail = await world.get(world.carla, id);
        assert.equal(detail.body.investedInCents, 2500);
        const list = await world.contributions(world.carla, id);
        assert.equal(list.status, 200);
        assert.deepEqual(
            rows(list.body),
            [reply.body].map(({ investedInCents: _ignored, ...rest }) => rest),
        );
    });
});

void test("R5: dos miembros distintos y el administrador aportan y el total es la suma", async () => {
    await withInvestmentWorld(async (world) => {
        const id = String((await world.investment()).id);
        for (const [who, amountInCents] of [
            [world.beto, 100],
            [world.carla, 200],
            [world.ana, 300],
        ] as const) {
            const account = await world.account(who, 1000);
            const reply = await world.contribute(who, id, { accountId: account.id, amountInCents });
            assert.equal(reply.status, 201);
        }
        assert.equal((await world.get(world.lector, id)).body.investedInCents, 600);
        const byUser = await world.contributions(world.ana, id, `userId=${world.carla.user.id}`);
        assert.deepEqual(
            rows(byUser.body).map((row) => row.amountInCents),
            [200],
        );
    });
});

void test("R6: saldo insuficiente es 409 sin escribir nada", async () => {
    await withInvestmentWorld(async (world) => {
        const id = String((await world.investment()).id);
        const account = await world.account(world.beto, 100);
        const reply = await world.contribute(world.beto, id, { accountId: account.id, amountInCents: 101 });
        assert.equal(reply.status, 409);
        assert.equal(errorCode(reply), "insufficient_funds");
        assert.equal(await world.balance(world.beto, account.id), 100);
        assert.equal((await world.get(world.beto, id)).body.investedInCents, 0);
        assert.equal(rows((await world.contributions(world.beto, id)).body).length, 0);
    });
});

void test("R6: cuenta ajena y cuenta inexistente dan la misma respuesta 422", async () => {
    await withInvestmentWorld(async (world) => {
        const id = String((await world.investment()).id);
        const foreign = await world.account(world.carla, 1000);
        const alien = await world.contribute(world.beto, id, { accountId: foreign.id, amountInCents: 1 });
        const missing = await world.contribute(world.beto, id, { accountId: randomUUID(), amountInCents: 1 });
        assert.equal(alien.status, 422);
        assert.equal(missing.status, 422);
        assert.deepEqual(alien.body, missing.body);
        assert.equal(await world.balance(world.carla, foreign.id), 1000);
    });
});

void test("R6: monto invalido, accountId mal formado o ausente y campos extra son 400 por campo", async () => {
    await withInvestmentWorld(async (world) => {
        const id = String((await world.investment()).id);
        const account = await world.account(world.beto, 1000);
        const cases: [Body, string][] = [
            [{ accountId: account.id, amountInCents: 0 }, "amountInCents"],
            [{ accountId: account.id, amountInCents: -5 }, "amountInCents"],
            [{ accountId: account.id, amountInCents: 1.5 }, "amountInCents"],
            [{ accountId: account.id, amountInCents: "10" }, "amountInCents"],
            [{ accountId: account.id }, "amountInCents"],
            [{ accountId: "x", amountInCents: 1 }, "accountId"],
            [{ amountInCents: 1 }, "accountId"],
            [{ accountId: account.id, amountInCents: 1, userId: world.ana.user.id }, "userId"],
        ];
        for (const [body, field] of cases) {
            const reply = await world.contribute(world.beto, id, body);
            assert.equal(reply.status, 400, JSON.stringify(body));
            assert.deepEqual(detailFields(reply), [field]);
        }
        assert.equal(await world.balance(world.beto, account.id), 1000);
    });
});

void test("R7: aporte 401 sin token y 403 al lector global, al lector, al ajeno y a un id inexistente; 404 al global con id fantasma", async () => {
    await withInvestmentWorld(async (world) => {
        const id = String((await world.investment()).id);
        const body = async (who: typeof world.ana) => ({
            accountId: (await world.account(who, 100)).id,
            amountInCents: 1,
        });
        assert.equal(
            (await world.contribute(undefined, id, { accountId: randomUUID(), amountInCents: 1 })).status,
            401,
        );
        assert.equal((await world.contribute(world.lectorGlobal, id, {})).status, 403);
        assert.equal((await world.contribute(world.lector, id, await body(world.lector))).status, 403);
        assert.equal((await world.contribute(world.ajeno, id, await body(world.ajeno))).status, 403);
        assert.equal((await world.contribute(world.admin, id, await body(world.admin))).status, 403);
        for (const fake of [randomUUID(), "no-es-uuid"]) {
            assert.equal((await world.contribute(world.beto, fake, await body(world.beto))).status, 403);
            assert.equal((await world.contribute(world.admin, fake, await body(world.admin))).status, 404);
        }
        assert.equal((await world.get(world.beto, id)).body.investedInCents, 0);
    });
});

void test("R9: el rendimiento positivo y negativo devuelve 201 con la forma exacta y se acumula en el detalle", async () => {
    await withInvestmentWorld(async (world) => {
        const id = String((await world.investment()).id);
        const gain = await world.registerReturn(world.ana, id, { amountInCents: 1000, description: " intereses " });
        assert.equal(gain.status, 201);
        assert.equal(gain.headers.get("cache-control"), "no-store");
        assert.deepEqual(Object.keys(gain.body).sort(), [
            "amountInCents",
            "createdAt",
            "description",
            "groupId",
            "id",
            "investmentId",
            "registeredBy",
            "totalReturnInCents",
        ]);
        assert.equal(gain.body.description, "intereses");
        assert.equal(gain.body.registeredBy, world.ana.user.id);
        assert.equal(gain.body.totalReturnInCents, 1000);
        const loss = await world.registerReturn(world.admin, id, { amountInCents: -1800 });
        assert.equal(loss.status, 201);
        assert.equal(loss.body.description, null);
        assert.equal(loss.body.totalReturnInCents, -800);
        assert.equal((await world.get(world.beto, id)).body.totalReturnInCents, -800);

        const list = await world.returns(world.carla, id, "sortBy=amountInCents&order=asc");
        assert.deepEqual(
            rows(list.body).map((row) => row.amountInCents),
            [-1800, 1000],
        );
    });
});

void test("R9: rendimiento 0, decimal, cadena o descripcion invalida y campos extra son 400", async () => {
    await withInvestmentWorld(async (world) => {
        const id = String((await world.investment()).id);
        const cases: [Body, string][] = [
            [{ amountInCents: 0 }, "amountInCents"],
            [{ amountInCents: 0.5 }, "amountInCents"],
            [{ amountInCents: "5" }, "amountInCents"],
            [{}, "amountInCents"],
            [{ amountInCents: 1, description: "" }, "description"],
            [{ amountInCents: 1, description: "x".repeat(501) }, "description"],
            [{ amountInCents: 1, extra: 1 }, "extra"],
        ];
        for (const [body, field] of cases) {
            const reply = await world.registerReturn(world.ana, id, body);
            assert.equal(reply.status, 400, JSON.stringify(body));
            assert.deepEqual(detailFields(reply), [field]);
        }
        assert.equal((await world.get(world.ana, id)).body.totalReturnInCents, 0);
    });
});

void test("R10: solo el gestor registra rendimientos: 403 al miembro, al lector, al lector global y al ajeno; 401 anonimo", async () => {
    await withInvestmentWorld(async (world) => {
        const id = String((await world.investment()).id);
        assert.equal((await world.registerReturn(undefined, id, { amountInCents: 1 })).status, 401);
        assert.equal((await world.registerReturn(world.lectorGlobal, id, { amountInCents: 1 })).status, 403);
        for (const who of [world.beto, world.lector, world.ajeno]) {
            assert.equal((await world.registerReturn(who, id, { amountInCents: 1 })).status, 403);
        }
        for (const fake of [randomUUID(), "no-es-uuid"]) {
            assert.equal((await world.registerReturn(world.ana, fake, { amountInCents: 1 })).status, 403);
            assert.equal((await world.registerReturn(world.admin, fake, { amountInCents: 1 })).status, 404);
        }
        assert.equal((await world.get(world.ana, id)).body.totalReturnInCents, 0);
    });
});

void test("R12: listado de inversiones por estado, orden y paginacion; hogar ajeno 403, grupo ausente 400, hogar inexistente 403/404", async () => {
    await withInvestmentWorld(async (world, app) => {
        const first = await world.investment({ name: "b" });
        await world.investment({ name: "a" });
        await world.investment({ name: "c" });
        const stored = await app.repos.investmentRepository.findById(String(first.id));
        stored?.liquidate();
        if (stored) await app.repos.investmentRepository.save(stored);

        const names = async (query: string) => rows((await world.list(world.beto, query)).body).map((row) => row.name);
        assert.deepEqual(await names("sortBy=name&order=asc"), ["a", "b", "c"]);
        assert.deepEqual(await names("estado=LIQUIDATED"), ["b"]);
        assert.deepEqual(await names("estado=ACTIVE&sortBy=name&order=desc"), ["c", "a"]);
        const page = await world.list(world.beto, "sortBy=name&order=asc&page=2&limit=2");
        assert.deepEqual([page.body.page, page.body.limit, page.body.total], [2, 2, 3]);
        assert.deepEqual(
            rows(page.body).map((row) => row.name),
            ["c"],
        );
        assert.equal((await world.list(world.ajeno)).status, 403);
        assert.equal((await world.list(world.lector)).status, 200);
        assert.equal((await world.list(world.admin)).status, 200);
        assert.equal((await world.list(world.beto, "estado=OPEN")).status, 400);
        assert.equal((await world.list(world.beto, "sortBy=expectedReturn")).status, 400);
        assert.equal((await world.list(world.beto, "otro=1")).status, 400);
        assert.equal((await app.call("GET", INVESTMENTS, world.beto)).status, 400);
        const missing = `${INVESTMENTS}?grupo=${randomUUID()}`;
        assert.equal((await app.call("GET", missing, world.beto)).status, 403);
        assert.equal((await app.call("GET", missing, world.admin)).status, 404);
    });
});

void test("R12: las inversiones, aportes y rendimientos de un hogar o inversion no aparecen en otros", async () => {
    await withInvestmentWorld(async (world, app) => {
        const other = await app.seedGroup(world.ana.user);
        const mine = await world.investment({ name: "mia" });
        const theirs = await world.investment({ groupId: other.id, name: "otra" });
        const account = await world.account(world.ana, 1000);
        await world.contribute(world.ana, String(mine.id), { accountId: account.id, amountInCents: 10 });
        await world.registerReturn(world.ana, String(theirs.id), { amountInCents: 5 });
        assert.deepEqual(
            rows((await world.list(world.ana)).body).map((row) => row.id),
            [mine.id],
        );
        assert.equal(rows((await world.contributions(world.ana, String(theirs.id))).body).length, 0);
        assert.equal(rows((await world.returns(world.ana, String(mine.id))).body).length, 0);
        assert.equal((await world.get(world.beto, String(theirs.id))).status, 403);
        assert.equal((await world.contributions(world.beto, String(theirs.id))).status, 403);
        assert.equal((await world.returns(world.ajeno, String(mine.id))).status, 403);
    });
});

void test("R12: las consultas de subrecursos validan sus parametros y rechazan los desconocidos", async () => {
    await withInvestmentWorld(async (world) => {
        const id = String((await world.investment()).id);
        for (const query of ["sortBy=status", "userId=x", "grupo=1", "page=0", "limit=100000"]) {
            assert.equal((await world.contributions(world.ana, id, query)).status, 400, query);
        }
        for (const query of ["sortBy=status", "userId=" + world.ana.user.id, "page=0"]) {
            assert.equal((await world.returns(world.ana, id, query)).status, 400, query);
        }
        assert.equal((await world.app.call("GET", `${INVESTMENTS}/${id}?x=1`, world.ana)).status, 400);
    });
});

void test("R16: otros metodos responden 405 con Allow y no existe PUT, PATCH ni DELETE", async () => {
    await withInvestmentWorld(async (world, app) => {
        const id = String((await world.investment()).id);
        const table: [string, string, string][] = [
            [INVESTMENTS, "GET, HEAD, POST", "PUT"],
            [INVESTMENTS, "GET, HEAD, POST", "DELETE"],
            [`${INVESTMENTS}/${id}`, "GET, HEAD", "POST"],
            [`${INVESTMENTS}/${id}`, "GET, HEAD", "PUT"],
            [`${INVESTMENTS}/${id}`, "GET, HEAD", "PATCH"],
            [`${INVESTMENTS}/${id}`, "GET, HEAD", "DELETE"],
            [`${INVESTMENTS}/${id}/aportes`, "GET, HEAD, POST", "PUT"],
            [`${INVESTMENTS}/${id}/aportes`, "GET, HEAD, POST", "PATCH"],
            [`${INVESTMENTS}/${id}/aportes`, "GET, HEAD, POST", "DELETE"],
            [`${INVESTMENTS}/${id}/rendimientos`, "GET, HEAD, POST", "PUT"],
            [`${INVESTMENTS}/${id}/rendimientos`, "GET, HEAD, POST", "PATCH"],
            [`${INVESTMENTS}/${id}/rendimientos`, "GET, HEAD, POST", "DELETE"],
        ];
        for (const [path, allow, method] of table) {
            const reply = await app.call(method, path, world.ana, {});
            assert.equal(reply.status, 405, `${method} ${path}`);
            assert.equal(reply.headers.get("allow"), allow, `${method} ${path}`);
            assert.equal(errorCode(reply), "method_not_allowed");
        }
    });
});

void test("R1, R5, R9, R12: todas las respuestas llevan Cache-Control: no-store", async () => {
    await withInvestmentWorld(async (world) => {
        const id = String((await world.investment()).id);
        const account = await world.account(world.beto, 100);
        const replies = [
            await world.get(world.beto, id),
            await world.list(world.beto),
            await world.contribute(world.beto, id, { accountId: account.id, amountInCents: 1 }),
            await world.contributions(world.beto, id),
            await world.registerReturn(world.ana, id, { amountInCents: 1 }),
            await world.returns(world.beto, id),
        ];
        for (const reply of replies) assert.equal(reply.headers.get("cache-control"), "no-store");
    });
});

void test("R16: un cuerpo grande es 413 y una codificacion desconocida es 415", async () => {
    await withInvestmentWorld(
        async (world, app) => {
            const big = await app.send("POST", INVESTMENTS, {
                token: world.ana.token,
                rawBody: JSON.stringify({ ...world.investmentBody(), name: "x".repeat(5000) }),
            });
            assert.equal(big.status, 413);
            const text = await fetch(`${app.baseURL}${INVESTMENTS}`, {
                method: "POST",
                headers: {
                    authorization: `Bearer ${world.ana.token}`,
                    "content-type": "application/json",
                    "content-encoding": "x-unknown",
                },
                body: JSON.stringify(world.investmentBody()),
            });
            assert.equal(text.status, 415);
        },
        { bodyLimitBytes: 1024 },
    );
});
