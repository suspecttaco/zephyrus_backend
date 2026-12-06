import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { NotificationType, SettlementStatus } from "../src/domain/enums.js";
import { actorsFor } from "../src/domain/settlement-state-machine.js";
import { errorCode, rows, withEntities } from "./support/entities-support.js";
import type { Actor } from "./support/entities-support.js";
import { withNotifications } from "./support/notifications-support.js";
import { PREFIXES, settlementWorld } from "./support/settlement-http.js";

const { CALCULATED_PENDING, NOTIFIED, PAID_UNDER_REVIEW, VERIFIED_SETTLED, CANCELLED } = SettlementStatus;
const ALL = Object.values(SettlementStatus);

void test("R18: PATCH /:id/estado con { estado } transiciona por ambos prefijos con el resultado de la ruta especifica", async () => {
    await withEntities(async (app) => {
        const world = await settlementWorld(app);
        for (const prefix of PREFIXES) {
            const id = await world.create(10, prefix);
            const twin = await world.create(10, prefix);
            const notified = await app.call("PATCH", `${prefix}/${id}/estado`, world.carla, {
                estado: NOTIFIED,
                notes: "aviso",
            });
            assert.equal(notified.status, 200);
            assert.equal(notified.body.status, NOTIFIED);
            assert.equal(notified.headers.get("cache-control"), "no-store");
            const specific = await world.patch(world.carla, twin, NOTIFIED, { notes: "aviso" }, prefix);
            assert.equal(specific.status, 200);
            assert.equal(notified.body.status, specific.body.status);
            assert.deepEqual(Object.keys(notified.body), Object.keys(specific.body));
            const entries = await world.history(id, world.ana, prefix);
            assert.deepEqual(
                entries.map((entry) => [entry.fromStatus, entry.toStatus, entry.actorUserId, entry.notes]),
                [
                    [null, CALCULATED_PENDING, world.ana.user.id, null],
                    [CALCULATED_PENDING, NOTIFIED, world.carla.user.id, "aviso"],
                ],
            );
            const paid = await app.call("PATCH", `${prefix}/${id}/estado`, world.beto, { estado: PAID_UNDER_REVIEW });
            assert.equal(paid.body.status, PAID_UNDER_REVIEW);
            assert.ok(paid.body.paidAt);
        }
    });
});

void test("R18: la ruta /estado y PATCH /:id con estado dan el mismo codigo en los 25 pares", async () => {
    await withEntities(async (app) => {
        const world = await settlementWorld(app, 200);
        for (const from of ALL) {
            for (const to of ALL) {
                const viaRoute = await world.create(5);
                const viaBody = await world.create(5);
                await world.advance(viaRoute, from);
                await world.advance(viaBody, from);
                const route = await app.call("PATCH", `${PREFIXES[0]}/${viaRoute}/estado`, world.ana, { estado: to });
                const body = await app.call("PATCH", `${PREFIXES[0]}/${viaBody}`, world.ana, { estado: to });
                assert.equal(route.status, actorsFor(from, to) === null ? 409 : 200, `${from} -> ${to}`);
                assert.equal(route.status, body.status, `${from} -> ${to}`);
                assert.equal(route.body.status, body.body.status, `${from} -> ${to}`);
            }
        }
    });
});

void test("R18/R7: cuerpo ausente, {}, estado invalido, clave extra o mezcla con edicion dan 400 y nada cambia", async () => {
    await withEntities(async (app) => {
        const world = await settlementWorld(app);
        const id = await world.create();
        const bodies: [string, unknown][] = [
            ["ausente", undefined],
            ["vacio", {}],
            ["CONFIRMADO", { estado: "CONFIRMADO" }],
            ["numerico", { estado: 1 }],
            ["minuscula", { estado: "notified" }],
            ["nulo", { estado: null }],
            ["solo notes", { notes: "x" }],
            ["status como sinonimo", { status: NOTIFIED }],
            ["mezcla con amountInCents", { estado: NOTIFIED, amountInCents: 5 }],
            ["clave extra", { estado: NOTIFIED, extra: true }],
            ["notes vacio", { estado: NOTIFIED, notes: "" }],
        ];
        for (const prefix of PREFIXES) {
            for (const [name, body] of bodies) {
                const reply = await app.call("PATCH", `${prefix}/${id}/estado`, world.carla, body);
                assert.equal(reply.status, 400, name);
                assert.equal(errorCode(reply), "invalid_request", name);
            }
        }
        assert.equal((await world.get(id)).body.status, CALCULATED_PENDING);
        assert.equal((await world.history(id)).length, 1);
    });
});

void test("R18/R4: 401 antes de validar y 403 para lector global, ajeno, lector del hogar, tercero y actor equivocado", async () => {
    await withEntities(async (app) => {
        const world = await settlementWorld(app);
        const id = await world.create();
        const forged: Actor = { user: world.carla.user, token: "abc.def.ghi" };
        for (const who of [undefined, forged]) {
            for (const body of [undefined, {}, { estado: "CONFIRMADO" }]) {
                assert.equal((await app.call("PATCH", `${PREFIXES[0]}/${id}/estado`, who, body)).status, 401);
            }
        }
        for (const who of [world.lectorGlobal, world.ajeno, world.lector, world.dani, world.beto]) {
            const reply = await app.call("PATCH", `${PREFIXES[0]}/${id}/estado`, who, { estado: NOTIFIED });
            assert.equal(reply.status, 403);
        }
        const forbiddenBeforeConflict = await app.call("PATCH", `${PREFIXES[0]}/${id}/estado`, world.dani, {
            estado: CALCULATED_PENDING,
        });
        assert.equal(forbiddenBeforeConflict.status, 403);
        assert.equal((await world.get(id)).body.status, CALCULATED_PENDING);
        assert.equal((await world.history(id)).length, 1);
    });
});

void test("R18/R5: id inexistente o mal formado da 403 al miembro y 404 al administrador global; eliminada 404", async () => {
    await withEntities(async (app) => {
        const world = await settlementWorld(app);
        for (const id of [randomUUID(), "1"]) {
            const body = { estado: NOTIFIED };
            assert.equal((await app.call("PATCH", `${PREFIXES[0]}/${id}/estado`, world.carla, body)).status, 403);
            assert.equal((await app.call("PATCH", `${PREFIXES[1]}/${id}/estado`, world.adminGlobal, body)).status, 404);
        }
        const id = await world.create();
        assert.equal((await app.call("DELETE", `${PREFIXES[0]}/${id}`, world.ana)).status, 204);
        const gone = await app.call("PATCH", `${PREFIXES[0]}/${id}/estado`, world.carla, { estado: NOTIFIED });
        assert.equal(gone.status, 404);
    });
});

void test("R18/R6: los 18 pares invalidos dan 409 por /estado y no cambian liquidacion, saldo ni historial", async () => {
    await withEntities(async (app) => {
        const world = await settlementWorld(app);
        let checked = 0;
        for (const from of ALL) {
            const id = await world.create(40);
            await world.advance(id, from);
            const before = JSON.stringify([(await world.get(id)).body, await world.history(id), await world.balance()]);
            for (const to of ALL) {
                if (actorsFor(from, to) !== null) continue;
                const reply = await app.call("PATCH", `${PREFIXES[1]}/${id}/estado`, world.ana, { estado: to });
                assert.equal(reply.status, 409, `${from} -> ${to}`);
                assert.equal(errorCode(reply), "conflict");
                checked += 1;
            }
            const after = JSON.stringify([(await world.get(id)).body, await world.history(id), await world.balance()]);
            assert.equal(after, before, from);
        }
        assert.equal(checked, 18);
    });
});

void test("R18/R8: VERIFIED_SETTLED por /estado reduce el saldo; 409 si la deuda no alcanza; CANCELLED no lo toca", async () => {
    await withEntities(async (app) => {
        const world = await settlementWorld(app);
        const id = await world.create(40);
        await world.advance(id, PAID_UNDER_REVIEW);
        const done = await app.call("PATCH", `${PREFIXES[0]}/${id}/estado`, world.carla, { estado: VERIFIED_SETTLED });
        assert.equal(done.status, 200);
        assert.deepEqual(await world.balance(), [60]);
        const big = await world.create(100);
        await world.advance(big, PAID_UNDER_REVIEW);
        const over = await app.call("PATCH", `${PREFIXES[0]}/${big}/estado`, world.carla, { estado: VERIFIED_SETTLED });
        assert.equal(over.status, 409);
        assert.equal((await world.get(big)).body.status, PAID_UNDER_REVIEW);
        const cancel = await app.call("PATCH", `${PREFIXES[0]}/${big}/estado`, world.carla, { estado: CANCELLED });
        assert.equal(cancel.status, 200);
        assert.deepEqual(await world.balance(), [60]);
    });
});

void test("R18: otros metodos sobre /estado responden 405 con Allow: PATCH, tambien sin cuerpo y con id inexistente", async () => {
    await withEntities(async (app) => {
        const world = await settlementWorld(app);
        const id = await world.create();
        for (const prefix of PREFIXES) {
            for (const method of ["GET", "POST", "PUT", "DELETE"]) {
                for (const target of [id, randomUUID()]) {
                    const reply = await app.call(method, `${prefix}/${target}/estado`, world.ana);
                    assert.equal(reply.status, 405, `${method} ${prefix}`);
                    assert.equal(reply.headers.get("allow"), "PATCH");
                }
            }
        }
    });
});

void test("R18: PATCH /:id con estado se conserva y la edicion sin estado no cambia", async () => {
    await withEntities(async (app) => {
        const world = await settlementWorld(app);
        const id = await world.create();
        const general = await app.call("PATCH", `${PREFIXES[0]}/${id}`, world.carla, { estado: NOTIFIED });
        assert.equal(general.status, 200);
        const id2 = await world.create();
        assert.equal((await app.call("PATCH", `${PREFIXES[0]}/${id2}`, world.ana, { notes: "x" })).status, 200);
        assert.equal((await app.call("PATCH", `${PREFIXES[0]}/${id2}/estado`, world.ana, { notes: "x" })).status, 400);
    });
});

void test("R18/R12: la ruta /estado deja una entrada de historial y notifica igual que la ruta especifica", async () => {
    await withNotifications(async (app) => {
        const world = await settlementWorld(app);
        const id = await world.create();
        await app.settle();
        const reply = await app.call("PATCH", `${PREFIXES[0]}/${id}/estado`, world.carla, { estado: NOTIFIED });
        assert.equal(reply.status, 200);
        await app.settle();
        const entries = await world.history(id);
        assert.equal(entries.length, 2);
        const inbox = await app.call("GET", "/api/v1/notificaciones", world.beto);
        assert.ok(rows(inbox.body).some((item) => item.type === NotificationType.SETTLEMENT_NOTIFIED));
    });
});
