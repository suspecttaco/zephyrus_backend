import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { GroupRole, UserRole } from "../src/domain/enums.js";
import { errorCode, rows, withEntities } from "./support/entities-support.js";
import type { Actor, EntitiesApp, Reply } from "./support/entities-support.js";

const SETTLE = "/api/v1/liquidaciones/saldar";

async function household(app: EntitiesApp, debt = 100) {
    const [ana, beto, carla, lector, ajeno] = [
        await app.actor(),
        await app.actor(),
        await app.actor(),
        await app.actor(),
        await app.actor(),
    ];
    const group = await app.seedGroup(ana.user, [
        [beto.user, GroupRole.MEMBER],
        [carla.user, GroupRole.MEMBER],
        [lector.user, GroupRole.READER],
    ]);
    const categoryId = await app.firstCategoryId();
    const created = await app.call("POST", "/api/v1/gastos", ana, {
        groupId: group.id,
        categoryId,
        description: "Compra",
        amountInCents: 300,
        split: [
            { userId: ana.user.id, amountInCents: 300 - debt },
            { userId: beto.user.id, amountInCents: debt },
        ],
    });
    assert.equal(created.status, 201);
    const body = (amountInCents: number, extra: Record<string, unknown> = {}) => ({
        groupId: group.id,
        fromUserId: beto.user.id,
        toUserId: ana.user.id,
        amountInCents,
        ...extra,
    });
    const pay = (who: Actor, payload: unknown): Promise<Reply> => app.call("POST", SETTLE, who, payload);
    const balance = async (): Promise<number[]> => {
        const reply = await app.call("GET", `/api/v1/grupos/${group.id}/balance`, ana);
        assert.equal(reply.status, 200);
        return rows(reply.body).map((entry) => entry.amountInCents as number);
    };
    const settlements = async () => {
        const reply = await app.call("GET", `/api/v1/liquidaciones?grupo=${group.id}`, ana);
        assert.equal(reply.status, 200);
        return rows(reply.body);
    };
    return { ana, beto, carla, lector, ajeno, group, body, pay, balance, settlements };
}

void test("R1: el 201 trae la liquidacion, remainingInCents y Cache-Control no-store", async () => {
    await withEntities(async (app) => {
        const { beto, ana, group, body, pay } = await household(app);
        const reply = await pay(beto, body(40, { notes: "efectivo" }));
        assert.equal(reply.status, 201);
        assert.equal(reply.headers.get("cache-control"), "no-store");
        assert.deepEqual(Object.keys(reply.body).sort(), [
            "amountInCents",
            "createdAt",
            "fromUserId",
            "groupId",
            "id",
            "notes",
            "paidAt",
            "remainingInCents",
            "status",
            "toUserId",
            "updatedAt",
            "verifiedAt",
        ]);
        assert.equal(reply.body.groupId, group.id);
        assert.equal(reply.body.fromUserId, beto.user.id);
        assert.equal(reply.body.toUserId, ana.user.id);
        assert.equal(reply.body.amountInCents, 40);
        assert.equal(reply.body.notes, "efectivo");
        assert.equal(reply.body.remainingInCents, 60);
        assert.equal(reply.body.status, "VERIFIED_SETTLED");
        assert.equal(reply.body.paidAt, reply.body.verifiedAt);
    });
});

void test("R1: otros metodos sobre saldar responden 405 con Allow: POST", async () => {
    await withEntities(async (app) => {
        const { beto } = await household(app);
        for (const method of ["GET", "PUT", "PATCH", "DELETE"]) {
            const reply = await app.call(method, SETTLE, beto);
            assert.equal(reply.status, 405, method);
            assert.equal(reply.headers.get("allow"), "POST", method);
        }
    });
});

void test("R2: cuerpos invalidos responden 400 invalid_request con details y no tocan el saldo", async () => {
    await withEntities(async (app) => {
        const { beto, body, pay, balance } = await household(app);
        const cases: [string, unknown][] = [
            ["monto 0", body(0)],
            ["monto negativo", body(-5)],
            ["monto decimal", body(1.5)],
            ["uuid mal formado", body(10, { groupId: "no-uuid" })],
            ["campo extra", body(10, { extra: true })],
            ["notes vacio", body(10, { notes: "" })],
        ];
        for (const [name, payload] of cases) {
            const reply = await pay(beto, payload);
            assert.equal(reply.status, 400, name);
            assert.equal(errorCode(reply), "invalid_request", name);
        }
        assert.deepEqual(await balance(), [100]);
    });
});

void test("R2: {} autenticado responde 400 con details de los cuatro campos obligatorios", async () => {
    await withEntities(async (app) => {
        const { beto, pay } = await household(app);
        const reply = await pay(beto, {});
        assert.equal(reply.status, 400);
        const details = (reply.body.error as { details: { field: string }[] }).details;
        assert.deepEqual(details.map((detail) => detail.field).sort(), [
            "amountInCents",
            "fromUserId",
            "groupId",
            "toUserId",
        ]);
    });
});

void test("R3: sin token o con token invalido 401, tambien con {} (gana a la validacion)", async () => {
    await withEntities(async (app) => {
        const { body } = await household(app);
        assert.equal((await app.call("POST", SETTLE, undefined, {})).status, 401);
        assert.equal((await app.call("POST", SETTLE, undefined, body(10))).status, 401);
        const forged: Actor = { user: (await app.actor()).user, token: "abc.def.ghi" };
        assert.equal((await app.call("POST", SETTLE, forged, body(10))).status, 401);
    });
});

void test("R3: 403 al rol global lector (antes de validar), al lector del hogar, al ajeno y a quien paga por otro", async () => {
    await withEntities(async (app) => {
        const { beto, carla, lector, ajeno, body, pay, balance } = await household(app);
        const globalReader = await app.actor(UserRole.READER);
        assert.equal((await pay(globalReader, {})).status, 403);
        assert.equal((await pay(globalReader, body(10))).status, 403);
        assert.equal((await pay(lector, body(10, { fromUserId: lector.user.id }))).status, 403);
        assert.equal((await pay(ajeno, body(10))).status, 403);
        assert.equal((await pay(ajeno, body(10, { groupId: randomUUID() }))).status, 403);
        assert.equal((await pay(carla, body(10))).status, 403);
        assert.deepEqual(await balance(), [100]);
        assert.equal((await pay(beto, body(10))).status, 201);
    });
});

void test("R3: el administrador del hogar y el HOUSEHOLD_ADMIN global registran el pago de otro miembro", async () => {
    await withEntities(async (app) => {
        const { ana, body, pay, balance } = await household(app);
        const admin = await app.actor(UserRole.HOUSEHOLD_ADMIN);
        assert.equal((await pay(ana, body(10))).status, 201);
        assert.equal((await pay(admin, body(10))).status, 201);
        assert.deepEqual(await balance(), [80]);
    });
});

void test("R4: mismo usuario, hogar inexistente y no miembros responden 422; sin escribir nada", async () => {
    await withEntities(async (app) => {
        const { ana, beto, ajeno, body, pay, balance, settlements } = await household(app);
        assert.equal((await pay(ana, body(10, { fromUserId: ana.user.id }))).status, 422);
        const admin = await app.actor(UserRole.HOUSEHOLD_ADMIN);
        assert.equal((await pay(admin, body(10, { groupId: randomUUID() }))).status, 422);
        assert.equal((await pay(beto, body(10, { groupId: randomUUID() }))).status, 403);
        assert.equal((await pay(ana, body(10, { fromUserId: ajeno.user.id }))).status, 422);
        assert.equal((await pay(beto, body(10, { toUserId: ajeno.user.id }))).status, 422);
        assert.deepEqual(await balance(), [100]);
        assert.deepEqual(await settlements(), []);
    });
});

void test("R5: sin saldo, dirección contraria, ya saldado y exceso responden 409 conflict sin tocar nada", async () => {
    await withEntities(async (app) => {
        const { ana, beto, carla, body, pay, balance, settlements } = await household(app);
        const noDebt = await pay(carla, body(10, { fromUserId: carla.user.id }));
        assert.equal(noDebt.status, 409);
        assert.equal(errorCode(noDebt), "conflict");
        const reverse = await pay(ana, body(10, { fromUserId: ana.user.id, toUserId: beto.user.id }));
        assert.equal(reverse.status, 409);
        const exceeds = await pay(beto, body(101));
        assert.equal(exceeds.status, 409);
        assert.deepEqual(await balance(), [100]);
        assert.deepEqual(await settlements(), []);
        assert.equal((await pay(beto, body(100))).status, 201);
        const settled = await pay(beto, body(1));
        assert.equal(settled.status, 409);
        assert.equal(errorCode(settled), "conflict");
        assert.equal((await settlements()).length, 1);
    });
});

void test("R6: pago parcial de 40 y total de 60 reducen el balance, quedan listados y no tocan otros pares", async () => {
    await withEntities(async (app) => {
        const { ana, beto, carla, group, body, pay, balance, settlements } = await household(app);
        const other = await app.call("POST", "/api/v1/gastos", ana, {
            groupId: group.id,
            categoryId: await app.firstCategoryId(),
            description: "Otra",
            amountInCents: 50,
            split: [{ userId: carla.user.id, amountInCents: 50 }],
        });
        assert.equal(other.status, 201);
        assert.deepEqual(
            (await balance()).sort((a, b) => a - b),
            [50, 100],
        );
        const partial = await pay(beto, body(40));
        assert.equal(partial.body.remainingInCents, 60);
        assert.deepEqual(
            (await balance()).sort((a, b) => a - b),
            [50, 60],
        );
        const total = await pay(beto, body(60));
        assert.equal(total.status, 201);
        assert.equal(total.body.remainingInCents, 0);
        assert.deepEqual(await balance(), [50]);
        const listed = await settlements();
        assert.equal(listed.length, 2);
        assert.ok(listed.every((entry) => entry.status === "VERIFIED_SETTLED"));
    });
});

void test("R9: PATCH y DELETE sobre un pago de saldar responden 409 y POST /liquidaciones no cambia saldos", async () => {
    await withEntities(async (app) => {
        const { beto, ana, group, body, pay, balance } = await household(app);
        const paid = await pay(beto, body(40));
        const path = `/api/v1/liquidaciones/${String(paid.body.id)}`;
        assert.equal((await app.call("PATCH", path, beto, { notes: "x" })).status, 409);
        assert.equal((await app.call("DELETE", path, beto)).status, 409);
        assert.deepEqual(await balance(), [60]);
        const crud = await app.call("POST", "/api/v1/liquidaciones", beto, {
            groupId: group.id,
            fromUserId: beto.user.id,
            toUserId: ana.user.id,
            amountInCents: 10,
        });
        assert.equal(crud.status, 201);
        assert.deepEqual(await balance(), [60]);
    });
});
