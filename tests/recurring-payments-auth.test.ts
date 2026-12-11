import { test } from "node:test";
import assert from "node:assert/strict";
import { errorCode } from "./support/entities-support.js";
import type { Body } from "./support/entities-support.js";
import { RECURRING, paymentBody, withRecurringWorld } from "./support/recurring-payment-http.js";

const ID_PATHS = (id: string): [string, string, unknown?][] => [
    ["GET", `${RECURRING}/${id}`],
    ["PUT", `${RECURRING}/${id}`, undefined],
    ["DELETE", `${RECURRING}/${id}`],
    ["POST", `${RECURRING}/${id}/confirmaciones`, { occurrenceDate: "2026-12-12" }],
];

void test("R13: sin token toda ruta responde 401 antes que cualquier otro error", async () => {
    await withRecurringWorld(async (world, app) => {
        const accountId = await world.account(world.ana);
        const created = await world.payment(world.ana, paymentBody(accountId));
        const id = String(created.id);
        const calls: [string, string, unknown][] = [
            ["GET", RECURRING, undefined],
            ["POST", RECURRING, {}],
            ["GET", `${RECURRING}/${id}`, undefined],
            ["PUT", `${RECURRING}/${id}`, {}],
            ["DELETE", `${RECURRING}/${id}`, undefined],
            ["POST", `${RECURRING}/${id}/confirmaciones`, {}],
            ["GET", `${RECURRING}/ocurrencias?from=x`, undefined],
            ["PATCH", RECURRING, {}],
        ];
        for (const [method, path, body] of calls) {
            const reply = await app.call(method, path, undefined, body);
            assert.equal(reply.status, 401, `${method} ${path}`);
        }
    });
});

void test("R13: el lector global lee lo propio (200) y no puede escribir (403 en las cuatro escrituras)", async () => {
    await withRecurringWorld(async (world) => {
        const reader = world.lectorGlobal;
        assert.equal((await world.list(reader)).status, 200);
        assert.equal((await world.occurrences(reader, "from=2026-12-01&to=2027-01-01")).status, 200);
        const accountId = await world.account(world.ana);
        const created = await world.payment(world.ana, paymentBody(accountId));
        const id = String(created.id);
        const writes = [
            await world.create(reader, paymentBody(accountId)),
            await world.put(reader, id, paymentBody(accountId)),
            await world.remove(reader, id),
            await world.confirm(reader, id, { occurrenceDate: "2026-12-12" }),
        ];
        for (const reply of writes) {
            assert.equal(reply.status, 403);
            assert.equal(errorCode(reply), "forbidden");
        }
        assert.deepEqual((await world.get(world.ana, id)).body, created);
    });
});

void test("R13: pago ajeno, inexistente y mal formado dan el mismo 404, tambien al administrador global", async () => {
    await withRecurringWorld(async (world) => {
        const accountId = await world.account(world.ana);
        const created = await world.payment(world.ana, paymentBody(accountId));
        const id = String(created.id);
        const attackerAccount = await world.account(world.beto);
        for (const who of [world.beto, world.admin]) {
            const messages = new Set<unknown>();
            for (const target of [id, crypto.randomUUID(), "no-es-uuid"]) {
                for (const [method, path] of ID_PATHS(target)) {
                    const body =
                        method === "PUT"
                            ? paymentBody(who === world.beto ? attackerAccount : accountId, { name: "Robado" })
                            : method === "POST"
                              ? { occurrenceDate: "2026-12-12" }
                              : undefined;
                    const reply = await world.app.call(method, path, who, body);
                    assert.equal(reply.status, 404, `${method} ${path}`);
                    messages.add((reply.body.error as Body).message);
                }
            }
            assert.deepEqual([...messages], ["The requested resource was not found."]);
        }
    });
});

void test("R13: la victima queda intacta tras los intentos ajenos: pago, saldo y movimientos", async () => {
    await withRecurringWorld(async (world, app) => {
        const accountId = await world.account(world.ana);
        await world.fund(world.ana, accountId, 100_000);
        const created = await world.payment(world.ana, paymentBody(accountId));
        const id = String(created.id);
        await world.confirm(world.beto, id, { occurrenceDate: "2026-12-12" });
        await world.put(world.beto, id, paymentBody(await world.account(world.beto), { name: "Robado" }));
        await world.remove(world.beto, id);
        await world.remove(world.admin, id);
        assert.deepEqual((await world.get(world.ana, id)).body, created);
        const account = await app.call("GET", `/api/v1/accounts/${accountId}`, world.ana);
        assert.equal(account.body.balanceInCents, 100_000);
        const movements = await app.call("GET", `/api/v1/accounts/${accountId}/movements`, world.ana);
        assert.equal(movements.body.total, 1);
    });
});

void test("R13: usar la cuenta de otro usuario para crear o editar da 404 y no crea ni mueve nada", async () => {
    await withRecurringWorld(async (world) => {
        const victim = await world.account(world.ana);
        const mine = await world.account(world.beto);
        const created = await world.payment(world.beto, paymentBody(mine));
        assert.equal((await world.create(world.beto, paymentBody(victim))).status, 404);
        assert.equal((await world.put(world.beto, String(created.id), paymentBody(victim))).status, 404);
        assert.equal((await world.list(world.ana)).body.total, 0);
        assert.deepEqual((await world.get(world.beto, String(created.id))).body, created);
    });
});

void test("R13: el listado y las ocurrencias solo muestran lo propio, tambien para el administrador global", async () => {
    await withRecurringWorld(async (world) => {
        await world.payment(world.ana, paymentBody(await world.account(world.ana)));
        for (const who of [world.beto, world.admin]) {
            assert.equal((await world.list(who)).body.total, 0);
            const reply = await world.occurrences(who, "from=2026-12-01&to=2027-01-01");
            assert.equal(reply.status, 200);
            assert.equal(reply.body.total, 0);
        }
    });
});
