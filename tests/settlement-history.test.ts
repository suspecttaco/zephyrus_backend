import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { SettlementStatus } from "../src/domain/enums.js";
import { errorCode, rows, withEntities } from "./support/entities-support.js";
import { PREFIXES, settlementWorld } from "./support/settlement-http.js";
import type { SettlementWorld } from "./support/settlement-http.js";

const { CALCULATED_PENDING, NOTIFIED, PAID_UNDER_REVIEW, VERIFIED_SETTLED, CANCELLED } = SettlementStatus;
const SETTLE = "/api/v1/liquidaciones/saldar";

void test("R11: la cadena completa se lee en orden con autor, estados, nota e instante", async () => {
    await withEntities(async (app) => {
        const world = await settlementWorld(app);
        const id = await world.create(40);
        await world.patch(world.carla, id, NOTIFIED, { notes: "aviso" });
        await world.patch(world.beto, id, PAID_UNDER_REVIEW);
        await world.patch(world.carla, id, CALCULATED_PENDING, { notes: "no llego" });
        await world.patch(world.carla, id, NOTIFIED);
        await world.patch(world.beto, id, PAID_UNDER_REVIEW);
        await world.patch(world.ana, id, VERIFIED_SETTLED);
        const reply = await app.call("GET", `${PREFIXES[0]}/${id}/historial`, world.ana);
        assert.equal(reply.status, 200);
        assert.equal(reply.headers.get("cache-control"), "no-store");
        assert.deepEqual(Object.keys(reply.body), ["data"]);
        const entries = rows(reply.body);
        assert.deepEqual(
            entries.map((entry) => [entry.fromStatus, entry.toStatus, entry.actorUserId, entry.notes]),
            [
                [null, CALCULATED_PENDING, world.ana.user.id, null],
                [CALCULATED_PENDING, NOTIFIED, world.carla.user.id, "aviso"],
                [NOTIFIED, PAID_UNDER_REVIEW, world.beto.user.id, null],
                [PAID_UNDER_REVIEW, CALCULATED_PENDING, world.carla.user.id, "no llego"],
                [CALCULATED_PENDING, NOTIFIED, world.carla.user.id, null],
                [NOTIFIED, PAID_UNDER_REVIEW, world.beto.user.id, null],
                [PAID_UNDER_REVIEW, VERIFIED_SETTLED, world.ana.user.id, null],
            ],
        );
        for (const entry of entries) {
            assert.deepEqual(Object.keys(entry).sort(), [
                "actorUserId",
                "createdAt",
                "fromStatus",
                "id",
                "notes",
                "settlementId",
                "toStatus",
            ]);
            assert.equal(entry.settlementId, id);
            assert.equal(Number.isNaN(Date.parse(String(entry.createdAt))), false);
        }
        const instants = entries.map((entry) => Date.parse(String(entry.createdAt)));
        assert.deepEqual(
            instants,
            [...instants].sort((left, right) => left - right),
        );
    });
});

void test("R11: el alias devuelve exactamente el mismo historial", async () => {
    await withEntities(async (app) => {
        const world = await settlementWorld(app);
        const id = await world.create(40);
        await world.patch(world.carla, id, NOTIFIED, undefined, PREFIXES[1]);
        const first = await app.call("GET", `${PREFIXES[0]}/${id}/historial`, world.ana);
        const alias = await app.call("GET", `${PREFIXES[1]}/${id}/historial`, world.ana);
        assert.equal(alias.status, 200);
        assert.deepEqual(alias.body, first.body);
    });
});

void test("R11: cualquier miembro, incluido el lector del hogar, y el administrador global leen; el resto no", async () => {
    await withEntities(async (app) => {
        const world = await settlementWorld(app);
        const id = await world.create();
        for (const who of [world.ana, world.beto, world.carla, world.dani, world.lector, world.adminGlobal]) {
            assert.equal((await app.call("GET", `${PREFIXES[0]}/${id}/historial`, who)).status, 200, who.user.id);
        }
        for (const who of [world.ajeno, world.lectorGlobal]) {
            const reply = await app.call("GET", `${PREFIXES[0]}/${id}/historial`, who);
            assert.equal(reply.status, 403);
        }
        assert.equal((await app.call("GET", `${PREFIXES[0]}/${id}/historial`)).status, 401);
    });
});

void test("R11: id inexistente o mal formado da 403 al miembro y 404 al administrador global; eliminada da 404", async () => {
    await withEntities(async (app) => {
        const world = await settlementWorld(app);
        for (const id of [randomUUID(), "1"]) {
            assert.equal((await app.call("GET", `${PREFIXES[0]}/${id}/historial`, world.carla)).status, 403);
            assert.equal((await app.call("GET", `${PREFIXES[0]}/${id}/historial`, world.adminGlobal)).status, 404);
        }
        const id = await world.create();
        await app.call("DELETE", `${PREFIXES[0]}/${id}`, world.beto);
        assert.equal((await app.call("GET", `${PREFIXES[0]}/${id}/historial`, world.carla)).status, 404);
    });
});

void test("R11: una liquidacion sin historial devuelve data: []", async () => {
    await withEntities(async (app) => {
        const world = await settlementWorld(app);
        const seeded = await app.seedSettlement({ group: world.group, from: world.beto.user, to: world.carla.user });
        const reply = await app.call("GET", `${PREFIXES[0]}/${seeded.id}/historial`, world.ana);
        assert.equal(reply.status, 200);
        assert.deepEqual(reply.body, { data: [] });
    });
});

void test("R11: otros metodos sobre /historial responden 405 con Allow: GET, HEAD", async () => {
    await withEntities(async (app) => {
        const world = await settlementWorld(app);
        const id = await world.create();
        for (const prefix of PREFIXES) {
            for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
                const reply = await app.call(
                    method,
                    `${prefix}/${id}/historial`,
                    world.ana,
                    method === "POST" ? {} : undefined,
                );
                assert.equal(reply.status, 405, method);
                assert.equal(reply.headers.get("allow"), "GET, HEAD");
            }
        }
    });
});

void test("R13: POST /liquidaciones deja la entrada de creacion con el usuario autenticado como autor", async () => {
    await withEntities(async (app) => {
        const world = await settlementWorld(app);
        const created = await app.call("POST", PREFIXES[1], world.beto, {
            groupId: world.group.id,
            fromUserId: world.beto.user.id,
            toUserId: world.carla.user.id,
            amountInCents: 25,
        });
        assert.equal(created.status, 201);
        const [entry, ...rest] = await world.history(String(created.body.id));
        assert.deepEqual(rest, []);
        assert.equal(entry.fromStatus, null);
        assert.equal(entry.toStatus, CALCULATED_PENDING);
        assert.equal(entry.actorUserId, world.beto.user.id);
    });
});

async function settled(app: Parameters<Parameters<typeof withEntities>[0]>[0], world: SettlementWorld, cents: number) {
    const reply = await app.call("POST", SETTLE, world.beto, {
        groupId: world.group.id,
        fromUserId: world.beto.user.id,
        toUserId: world.carla.user.id,
        amountInCents: cents,
    });
    assert.equal(reply.status, 201);
    return String(reply.body.id);
}

void test("R13: saldar deja la entrada VERIFIED_SETTLED con el autor y esa liquidacion es terminal", async () => {
    await withEntities(async (app) => {
        const world = await settlementWorld(app);
        const id = await settled(app, world, 40);
        const entries = await world.history(id);
        assert.equal(entries.length, 1);
        assert.equal(entries[0].fromStatus, null);
        assert.equal(entries[0].toStatus, VERIFIED_SETTLED);
        assert.equal(entries[0].actorUserId, world.beto.user.id);
        for (const status of Object.values(SettlementStatus)) {
            const reply = await world.patch(world.ana, id, status);
            assert.equal(reply.status, 409, status);
            const general = await app.call("PATCH", `${PREFIXES[0]}/${id}`, world.ana, { estado: status });
            assert.equal(general.status, 409, status);
        }
        assert.equal((await app.call("PATCH", `${PREFIXES[0]}/${id}`, world.beto, { notes: "x" })).status, 409);
        assert.equal((await app.call("DELETE", `${PREFIXES[0]}/${id}`, world.beto)).status, 409);
        assert.equal((await world.history(id)).length, 1);
        assert.deepEqual(await world.balance(), [60]);
    });
});

void test("R13: el PATCH de edicion no escribe historial y DELETE tampoco; la liquidacion eliminada deja de ser legible", async () => {
    await withEntities(async (app) => {
        const world = await settlementWorld(app);
        const id = await world.create();
        assert.equal((await app.call("PATCH", `${PREFIXES[0]}/${id}`, world.beto, { notes: "n" })).status, 200);
        assert.equal((await app.call("PATCH", `${PREFIXES[0]}/${id}`, world.beto, { amountInCents: 7 })).status, 200);
        assert.equal((await world.history(id)).length, 1);
        assert.equal((await app.call("DELETE", `${PREFIXES[0]}/${id}`, world.beto)).status, 204);
        assert.equal((await app.call("GET", `${PREFIXES[0]}/${id}/historial`, world.ana)).status, 404);
    });
});

void test("R13: DELETE sigue permitido en CALCULATED_PENDING y CANCELLED y prohibido en los demas estados", async () => {
    await withEntities(async (app) => {
        const world = await settlementWorld(app);
        for (const [state, expected] of [
            [CALCULATED_PENDING, 204],
            [NOTIFIED, 409],
            [PAID_UNDER_REVIEW, 409],
            [VERIFIED_SETTLED, 409],
            [CANCELLED, 204],
        ] as const) {
            const id = await world.create(10);
            await world.advance(id, state);
            assert.equal((await app.call("DELETE", `${PREFIXES[0]}/${id}`, world.beto)).status, expected, state);
        }
    });
});

void test("R13: la edicion sigue limitada a CALCULATED_PENDING y status sigue dando 400", async () => {
    await withEntities(async (app) => {
        const world = await settlementWorld(app);
        const id = await world.create();
        await world.advance(id, NOTIFIED);
        assert.equal((await app.call("PATCH", `${PREFIXES[0]}/${id}`, world.beto, { notes: "x" })).status, 409);
        const status = await app.call("PATCH", `${PREFIXES[0]}/${id}`, world.beto, { status: CANCELLED });
        assert.equal(status.status, 400);
        assert.equal(errorCode(status), "invalid_request");
        assert.equal((await world.get(id)).body.status, NOTIFIED);
    });
});

void test("R13: saldar y VERIFIED_SETTLED por la maquina bajan el saldo exactamente una vez por liquidacion", async () => {
    await withEntities(async (app) => {
        const world = await settlementWorld(app);
        assert.deepEqual(await world.balance(), [100]);
        await settled(app, world, 30);
        assert.deepEqual(await world.balance(), [70]);
        const id = await world.create(25);
        await world.advance(id, VERIFIED_SETTLED);
        assert.deepEqual(await world.balance(), [45]);
        assert.equal((await world.patch(world.ana, id, VERIFIED_SETTLED)).status, 409);
        assert.deepEqual(await world.balance(), [45]);
    });
});

void test("R12: las rutas especificas y la general escriben el mismo historial", async () => {
    await withEntities(async (app) => {
        const world = await settlementWorld(app);
        const specific = await world.create();
        await world.patch(world.carla, specific, NOTIFIED);
        const general = await world.create();
        await app.call("PATCH", `${PREFIXES[0]}/${general}`, world.carla, { estado: NOTIFIED });
        const shape = async (id: string) =>
            (await world.history(id)).map((entry) => [entry.fromStatus, entry.toStatus, entry.actorUserId]);
        assert.deepEqual(await shape(specific), await shape(general));
    });
});
