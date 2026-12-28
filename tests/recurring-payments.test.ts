import { test } from "node:test";
import assert from "node:assert/strict";
import { RecurringPayment } from "../src/domain/entities/recurring-payment.js";
import { errorCode, rows } from "./support/entities-support.js";
import type { Body, Reply } from "./support/entities-support.js";
import { RECURRING, paymentBody, withRecurringWorld } from "./support/recurring-payment-http.js";

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const CIVIL = /^\d{4}-\d{2}-\d{2}$/;
const PAYMENT_KEYS = [
    "accountId",
    "amountInCents",
    "category",
    "createdAt",
    "frequency",
    "id",
    "name",
    "nextDueDate",
    "payDay",
    "payMonth",
    "processingDays",
    "startDate",
    "updatedAt",
];

const detailFields = (reply: Reply): string[] =>
    [...new Set(((reply.body.error as Body).details as { field: string }[]).map((detail) => detail.field))].sort();
const names = (reply: Reply): unknown[] => rows(reply.body).map((row) => row.name);

void test("R1: el 201 de alta trae la forma exacta, no-store, sin movimientos ni cambio de saldo", async () => {
    await withRecurringWorld(async (world, app) => {
        const accountId = await world.account(world.ana);
        const reply = await world.create(
            world.ana,
            paymentBody(accountId, { name: "  Internet  ", category: "UTILITIES" }),
        );
        assert.equal(reply.status, 201);
        assert.equal(reply.headers.get("cache-control"), "no-store");
        assert.deepEqual(Object.keys(reply.body).sort(), PAYMENT_KEYS);
        assert.equal(reply.body.name, "Internet");
        assert.equal(reply.body.amountInCents, 59900);
        assert.equal(reply.body.frequency, "MONTHLY");
        assert.equal(reply.body.payDay, 12);
        assert.equal(reply.body.payMonth, null);
        assert.equal(reply.body.startDate, "2026-12-10");
        assert.equal(reply.body.nextDueDate, "2026-12-12");
        assert.equal(reply.body.category, "UTILITIES");
        assert.equal(reply.body.processingDays, 0);
        assert.equal(reply.body.accountId, accountId);
        assert.match(String(reply.body.createdAt), ISO);
        assert.match(reply.body.startDate, CIVIL);
        assert.equal(reply.body.createdAt, reply.body.updatedAt);

        const detail = await world.get(world.ana, String(reply.body.id));
        assert.equal(detail.status, 200);
        assert.equal(detail.headers.get("cache-control"), "no-store");
        assert.deepEqual(detail.body, reply.body);
        const movements = await app.call("GET", `/api/v1/cuentas/${accountId}/movimientos`, world.ana);
        assert.equal(movements.body.total, 0);
        const account = await app.call("GET", `/api/v1/cuentas/${accountId}`, world.ana);
        assert.equal(account.body.balanceInCents, 0);
    });
});

void test("R1: una cuenta de tarjeta, de debito o de efectivo se acepta y la frecuencia anual guarda el mes", async () => {
    await withRecurringWorld(async (world) => {
        const accounts = [
            await world.account(world.ana),
            await world.card(world.ana),
            await world.account(world.ana, { name: "Efectivo", type: "CASH" }),
        ];
        for (const accountId of accounts) {
            assert.equal((await world.create(world.ana, paymentBody(accountId))).status, 201);
        }
        const yearly = await world.create(
            world.ana,
            paymentBody(accounts[0], { frequency: "YEARLY", payDay: 29, payMonth: 2, startDate: "2026-01-01" }),
        );
        assert.equal(yearly.status, 201);
        assert.equal(yearly.body.payMonth, 2);
        assert.equal(yearly.body.nextDueDate, "2027-02-28");
    });
});

void test("R1: los datos invalidos responden 400 con el campo y no crean nada", async () => {
    await withRecurringWorld(async (world) => {
        const accountId = await world.account(world.ana);
        const cases: [string, Body, string][] = [
            ["monto 0", { amountInCents: 0 }, "amountInCents"],
            ["nombre vacio", { name: " " }, "name"],
            ["frecuencia", { frequency: "DAILY" }, "frequency"],
            ["dia semanal 8", { frequency: "WEEKLY", payDay: 8 }, "payDay"],
            ["anual sin mes", { frequency: "YEARLY", payDay: 5 }, "payMonth"],
            ["mes en mensual", { payMonth: 3 }, "payMonth"],
            ["30 de febrero", { frequency: "YEARLY", payDay: 30, payMonth: 2 }, "payDay"],
            ["fecha mala", { startDate: "2026-02-30" }, "startDate"],
            ["demora 11", { processingDays: 11 }, "processingDays"],
            ["categoria", { category: "FOO" }, "category"],
            ["campo extra", { recurringPaymentId: "x" }, "recurringPaymentId"],
        ];
        for (const [label, extra, field] of cases) {
            const reply = await world.create(world.ana, paymentBody(accountId, extra));
            assert.equal(reply.status, 400, label);
            assert.equal(errorCode(reply), "invalid_request", label);
            assert.deepEqual(detailFields(reply), [field], label);
        }
        assert.equal((await world.list(world.ana)).body.total, 0);
    });
});

void test("R1: una cuenta ajena, inexistente o mal formada da 404 uniforme", async () => {
    await withRecurringWorld(async (world) => {
        const foreign = await world.account(world.beto);
        const messages = new Set<unknown>();
        for (const accountId of [foreign, crypto.randomUUID(), "no-es-uuid"]) {
            const reply = await world.create(world.ana, paymentBody(accountId));
            assert.equal(reply.status, 404);
            messages.add((reply.body.error as Body).message);
        }
        assert.equal(messages.size, 1);
        assert.equal((await world.list(world.ana)).body.total, 0);
    });
});

void test("R1: con 99 pagos el 100 responde 201 y el 101 responde 409; otro usuario no se afecta", async () => {
    await withRecurringWorld(async (world, app) => {
        const accountId = await world.account(world.ana);
        const other = await world.account(world.beto);
        const seed = await world.payment(world.ana, paymentBody(accountId));
        const template = await app.repos.recurringPaymentRepository.findById(String(seed.id));
        assert.ok(template);
        for (let index = 0; index < 98; index += 1) {
            await app.repos.recurringPaymentRepository.save(
                RecurringPayment.create({
                    id: crypto.randomUUID(),
                    userId: world.ana.user.id,
                    name: `Seed ${String(index)}`,
                    amountInCents: 100,
                    frequency: template.frequency,
                    payDay: 5,
                    payMonth: null,
                    startDate: template.startDate,
                    accountId,
                    category: null,
                    processingDays: 0,
                }),
            );
        }
        assert.equal((await world.create(world.ana, paymentBody(accountId))).status, 201);
        const over = await world.create(world.ana, paymentBody(accountId));
        assert.equal(over.status, 409);
        assert.equal(errorCode(over), "limit_reached");
        assert.equal((await world.list(world.ana, "limit=1")).body.total, 100);
        assert.equal((await world.create(world.beto, paymentBody(other))).status, 201);
    });
});

void test("R2: el listado pagina, ordena por nombre, filtra y deja vacio con total 0", async () => {
    await withRecurringWorld(async (world) => {
        assert.deepEqual((await world.list(world.ana)).body.data, []);
        assert.equal((await world.list(world.ana)).body.total, 0);
        const one = await world.account(world.ana);
        const two = await world.account(world.ana, { name: "Otra", type: "CASH" });
        await world.payment(world.ana, paymentBody(one, { name: "Cable", amountInCents: 200, category: "UTILITIES" }));
        await world.payment(
            world.ana,
            paymentBody(two, { name: "Agua", amountInCents: 300, frequency: "WEEKLY", payDay: 2 }),
        );
        await world.payment(world.ana, paymentBody(one, { name: "Beca", amountInCents: 100 }));
        const otherAccount = await world.account(world.beto);
        await world.payment(world.beto, paymentBody(otherAccount, { name: "Ajeno" }));

        const all = await world.list(world.ana);
        assert.equal(all.status, 200);
        assert.deepEqual(Object.keys(all.body).sort(), ["data", "limit", "page", "total", "totalPages"]);
        assert.deepEqual(names(all), ["Agua", "Beca", "Cable"]);
        assert.equal(all.body.total, 3);
        assert.equal(all.body.page, 1);
        assert.equal(all.body.limit, 20);
        assert.deepEqual(names(await world.list(world.ana, "sortBy=amountInCents&order=desc")), [
            "Agua",
            "Cable",
            "Beca",
        ]);
        assert.deepEqual(names(await world.list(world.ana, "sortBy=name&order=desc")), ["Cable", "Beca", "Agua"]);
        assert.deepEqual(names(await world.list(world.ana, `accountId=${two}`)), ["Agua"]);
        assert.deepEqual(names(await world.list(world.ana, "frequency=WEEKLY")), ["Agua"]);
        assert.deepEqual(names(await world.list(world.ana, "category=UTILITIES")), ["Cable"]);
        const second = await world.list(world.ana, "page=2&limit=2");
        assert.deepEqual(names(second), ["Cable"]);
        assert.equal(second.body.total, 3);
        assert.equal(second.body.totalPages, 2);
        assert.equal((await world.list(world.ana, "limit=101")).status, 400);
        assert.equal((await world.list(world.ana, "sortBy=payDay")).status, 400);
        assert.equal((await world.list(world.ana, "foo=1")).status, 400);
    });
});

void test("R3: PUT reemplaza el pago, cambia monto, frecuencia y cuenta, y conserva el alta", async () => {
    await withRecurringWorld(async (world) => {
        const one = await world.account(world.ana);
        const two = await world.account(world.ana, { name: "Otra", type: "CASH" });
        const created = await world.payment(
            world.ana,
            paymentBody(one, { startDate: "2026-12-01", category: "UTILITIES" }),
        );
        const reply = await world.put(
            world.ana,
            String(created.id),
            paymentBody(two, { name: "Fibra", amountInCents: 70000, frequency: "WEEKLY", payDay: 1 }),
        );
        assert.equal(reply.status, 200);
        assert.equal(reply.headers.get("cache-control"), "no-store");
        assert.deepEqual(Object.keys(reply.body).sort(), PAYMENT_KEYS);
        assert.equal(reply.body.name, "Fibra");
        assert.equal(reply.body.amountInCents, 70000);
        assert.equal(reply.body.frequency, "WEEKLY");
        assert.equal(reply.body.accountId, two);
        assert.equal(reply.body.category, null);
        assert.equal(reply.body.startDate, "2026-12-01");
        assert.equal(reply.body.nextDueDate, "2026-12-14");
        assert.equal(reply.body.createdAt, created.createdAt);
        assert.deepEqual((await world.get(world.ana, String(created.id))).body, reply.body);
        assert.equal((await world.put(world.ana, String(created.id), { name: "Solo" })).status, 400);
    });
});

void test("R3: editar con una cuenta ajena da 404 y deja el pago intacto", async () => {
    await withRecurringWorld(async (world) => {
        const mine = await world.account(world.ana);
        const theirs = await world.account(world.beto);
        const created = await world.payment(world.ana, paymentBody(mine));
        const reply = await world.put(world.ana, String(created.id), paymentBody(theirs, { name: "Robado" }));
        assert.equal(reply.status, 404);
        assert.deepEqual((await world.get(world.ana, String(created.id))).body, created);
    });
});

void test("R4: DELETE responde 204 sin cuerpo, el segundo DELETE y el GET dan 404", async () => {
    await withRecurringWorld(async (world) => {
        const created = await world.payment(world.ana, paymentBody(await world.account(world.ana)));
        const id = String(created.id);
        const removed = await world.remove(world.ana, id);
        assert.equal(removed.status, 204);
        assert.deepEqual(removed.body, {});
        assert.equal((await world.remove(world.ana, id)).status, 404);
        assert.equal((await world.get(world.ana, id)).status, 404);
        assert.equal((await world.list(world.ana)).body.total, 0);
    });
});

void test("R13: los metodos no permitidos responden 405 con Allow correcto", async () => {
    await withRecurringWorld(async (world, app) => {
        const created = await world.payment(world.ana, paymentBody(await world.account(world.ana)));
        const id = String(created.id);
        const cases: [string, string, string][] = [
            ["PUT", RECURRING, "GET, HEAD, POST"],
            ["DELETE", RECURRING, "GET, HEAD, POST"],
            ["PATCH", `${RECURRING}/${id}`, "GET, HEAD, PUT, DELETE"],
            ["POST", `${RECURRING}/${id}`, "GET, HEAD, PUT, DELETE"],
            ["GET", `${RECURRING}/${id}/confirmaciones`, "POST"],
            ["PUT", `${RECURRING}/${id}/confirmaciones`, "POST"],
            ["POST", `${RECURRING}/ocurrencias`, "GET, HEAD"],
            ["DELETE", `${RECURRING}/ocurrencias`, "GET, HEAD"],
        ];
        for (const [method, path, allow] of cases) {
            const reply = await app.call(method, path, world.ana, method === "GET" ? undefined : {});
            assert.equal(reply.status, 405, `${method} ${path}`);
            assert.equal(errorCode(reply), "method_not_allowed");
            assert.equal(reply.headers.get("allow"), allow, `${method} ${path}`);
        }
    });
});

void test("R13: cuerpo demasiado grande 413 y codificacion no soportada 415, sin crear nada", async () => {
    await withRecurringWorld(async (world, app) => {
        const accountId = await world.account(world.ana);
        const large = await app.send("POST", RECURRING, {
            token: world.ana.token,
            body: paymentBody(accountId, { name: "a".repeat(110_000) }),
        });
        assert.equal(large.status, 413);
        const encoded = await fetch(`${app.baseURL}${RECURRING}`, {
            method: "POST",
            headers: {
                authorization: `Bearer ${world.ana.token}`,
                "content-type": "application/json",
                "content-encoding": "rot13",
            },
            body: JSON.stringify(paymentBody(accountId)),
        });
        assert.equal(encoded.status, 415);
        assert.equal((await world.list(world.ana)).body.total, 0);
    });
});

void test("R2: un pago confirmado salta su ocurrencia en nextDueDate", async () => {
    await withRecurringWorld(async (world) => {
        const accountId = await world.account(world.ana);
        await world.fund(world.ana, accountId);
        const created = await world.payment(world.ana, paymentBody(accountId));
        const confirmed = await world.confirm(world.ana, String(created.id), { occurrenceDate: "2026-12-12" });
        assert.equal(confirmed.status, 201);
        assert.equal((await world.get(world.ana, String(created.id))).body.nextDueDate, "2027-01-12");
    });
});

void test("R13: filtrar por una cuenta ajena, inexistente o mal formada da 404 uniforme, no una lista vacia", async () => {
    await withRecurringWorld(async (world) => {
        const mine = await world.account(world.ana);
        const theirs = await world.account(world.beto);
        await world.payment(world.ana, paymentBody(mine));
        assert.equal((await world.list(world.ana, `accountId=${mine}`)).status, 200);
        const messages = new Set<unknown>();
        for (const accountId of [theirs, crypto.randomUUID(), "no-es-uuid"]) {
            const reply = await world.list(world.ana, `accountId=${accountId}`);
            assert.equal(reply.status, 404, accountId);
            messages.add((reply.body.error as Body).message);
        }
        assert.equal(messages.size, 1);
    });
});

void test("R13: filtrar las ocurrencias por una cuenta o un pago ajenos, inexistentes o mal formados da 404", async () => {
    await withRecurringWorld(async (world) => {
        const mine = await world.account(world.ana);
        const theirs = await world.account(world.beto);
        const own = await world.payment(world.ana, paymentBody(mine));
        const foreign = await world.payment(world.beto, paymentBody(theirs));
        const range = "from=2026-12-01&to=2027-01-01";
        assert.equal(
            (await world.occurrences(world.ana, `${range}&accountId=${mine}&paymentId=${String(own.id)}`)).status,
            200,
        );
        for (const filter of [
            `accountId=${theirs}`,
            `accountId=${crypto.randomUUID()}`,
            "accountId=no-es-uuid",
            `paymentId=${String(foreign.id)}`,
            `paymentId=${crypto.randomUUID()}`,
            "paymentId=no-es-uuid",
        ]) {
            const reply = await world.occurrences(world.ana, `${range}&${filter}`);
            assert.equal(reply.status, 404, filter);
        }
    });
});
