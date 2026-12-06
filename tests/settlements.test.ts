import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { SettlementPayment } from "../src/domain/entities/settlement-payment.js";
import { GroupRole, SettlementStatus, UserRole } from "../src/domain/enums.js";
import { errorCode, rows, withEntities } from "./support/entities-support.js";
import type { Body, EntitiesApp } from "./support/entities-support.js";

const { MEMBER, READER } = GroupRole;

async function household(app: EntitiesApp) {
    const ana = await app.actor();
    const beto = await app.actor();
    const carla = await app.actor();
    const lector = await app.actor();
    const ajeno = await app.actor();
    const group = await app.seedGroup(ana.user, [
        [beto.user, MEMBER],
        [carla.user, MEMBER],
        [lector.user, READER],
    ]);
    return { ana, beto, carla, lector, ajeno, group };
}

async function withStatus(app: EntitiesApp, base: SettlementPayment, status: SettlementStatus): Promise<void> {
    const paidAt = status === SettlementStatus.PAID_UNDER_REVIEW || status === SettlementStatus.VERIFIED_SETTLED;
    await app.repos.settlementRepository.save(
        base.with({
            status,
            paidAt: paidAt ? new Date() : undefined,
            verifiedAt: status === SettlementStatus.VERIFIED_SETTLED ? new Date() : undefined,
        }),
    );
}

void test("crear una liquidación responde 201 en estado pendiente con el DTO completo", async () => {
    await withEntities(async (app) => {
        const { beto, carla, group } = await household(app);
        const reply = await app.call("POST", "/api/v1/liquidacionpagos", beto, {
            groupId: group.id,
            fromUserId: beto.user.id,
            toUserId: carla.user.id,
            amountInCents: 750,
            notes: " transferencia ",
        });
        assert.equal(reply.status, 201);
        assert.deepEqual(Object.keys(reply.body).sort(), [
            "amountInCents",
            "createdAt",
            "fromUserId",
            "groupId",
            "id",
            "notes",
            "paidAt",
            "status",
            "toUserId",
            "updatedAt",
            "verifiedAt",
        ]);
        assert.equal(reply.body.status, SettlementStatus.CALCULATED_PENDING);
        assert.equal(reply.body.notes, "transferencia");
        assert.deepEqual([reply.body.paidAt, reply.body.verifiedAt], [null, null]);
    });
});

void test("un miembro solo crea liquidaciones donde es el deudor; el administrador del hogar, cualquiera", async () => {
    await withEntities(async (app) => {
        const { ana, beto, carla, lector, ajeno, group } = await household(app);
        const create = (who: typeof beto, from: typeof beto, to: typeof beto) =>
            app.call("POST", "/api/v1/liquidacionpagos", who, {
                groupId: group.id,
                fromUserId: from.user.id,
                toUserId: to.user.id,
                amountInCents: 100,
            });
        assert.equal((await create(beto, carla, beto)).status, 403);
        assert.equal((await create(beto, beto, carla)).status, 201);
        assert.equal((await create(ana, carla, beto)).status, 201);
        assert.equal((await create(lector, lector, beto)).status, 403);
        assert.equal((await create(ajeno, ajeno, beto)).status, 403);
        const nobody = await app.call("POST", "/api/v1/liquidacionpagos", undefined, {});
        assert.equal(nobody.status, 401);
    });
});

void test("crear una liquidación valida: 400 de forma y de campos de estado, 422 mismos usuarios, no miembros y hogar inexistente", async () => {
    await withEntities(async (app) => {
        const { beto, carla, ajeno, group } = await household(app);
        const admin = await app.actor(UserRole.HOUSEHOLD_ADMIN);
        const body = (overrides: Body = {}): Body => ({
            groupId: group.id,
            fromUserId: beto.user.id,
            toUserId: carla.user.id,
            amountInCents: 100,
            ...overrides,
        });
        for (const overrides of [
            { amountInCents: 0 },
            { amountInCents: 1.5 },
            { status: SettlementStatus.VERIFIED_SETTLED },
            { paidAt: "2026-11-01T00:00:00Z" },
            { verifiedAt: "2026-11-01T00:00:00Z" },
            { groupId: "1" },
            { notes: "x".repeat(1001) },
        ]) {
            const reply = await app.call("POST", "/api/v1/liquidacionpagos", beto, body(overrides));
            assert.equal(reply.status, 400, JSON.stringify(overrides));
        }
        const same = await app.call("POST", "/api/v1/liquidacionpagos", beto, body({ toUserId: beto.user.id }));
        assert.equal(same.status, 422);
        assert.equal(errorCode(same), "unprocessable_entity");
        assert.equal(
            (await app.call("POST", "/api/v1/liquidacionpagos", beto, body({ toUserId: ajeno.user.id }))).status,
            422,
        );
        assert.equal(
            (await app.call("POST", "/api/v1/liquidacionpagos", admin, body({ groupId: randomUUID() }))).status,
            422,
        );
        await app.repos.groupRepository.softDelete(group.id, new Date());
        assert.equal((await app.call("POST", "/api/v1/liquidacionpagos", beto, body())).status, 422);
    });
});

void test("el listado exige grupo, filtra por deudor, acreedor y estado y rechaza un estado inválido con 400", async () => {
    await withEntities(async (app) => {
        const { ana, beto, carla, lector, ajeno, group } = await household(app);
        const first = await app.seedSettlement({ group, from: beto.user, to: carla.user });
        await app.seedSettlement({ group, from: carla.user, to: ana.user });
        await app.seedSettlement({ group, from: ana.user, to: beto.user });
        await withStatus(app, first, SettlementStatus.NOTIFIED);
        const base = `/api/v1/liquidacionpagos?grupo=${group.id}`;

        const all = await app.call("GET", base, lector);
        assert.equal(all.status, 200);
        assert.deepEqual([all.body.total, all.body.page, all.body.limit, all.body.totalPages], [3, 1, 20, 1]);
        assert.equal(all.headers.get("cache-control"), "no-store");
        assert.equal((await app.call("GET", `${base}&fromUserId=${beto.user.id}`, ana)).body.total, 1);
        assert.equal((await app.call("GET", `${base}&toUserId=${beto.user.id}`, ana)).body.total, 1);
        const notified = await app.call("GET", `${base}&status=NOTIFIED`, ana);
        assert.deepEqual(
            rows(notified.body).map((row) => row.id),
            [first.id],
        );
        assert.equal((await app.call("GET", `${base}&limit=2&page=2`, ana)).body.totalPages, 2);

        assert.equal((await app.call("GET", `${base}&status=PAGADA`, ana)).status, 400);
        assert.equal((await app.call("GET", "/api/v1/liquidacionpagos", ana)).status, 400);
        assert.equal((await app.call("GET", `${base}&x=1`, ana)).status, 400);
        assert.equal((await app.call("GET", base, ajeno)).status, 403);
    });
});

void test("el detalle devuelve la liquidación; ajeno, inexistente y no UUID dan 403 y el administrador global 404", async () => {
    await withEntities(async (app) => {
        const { beto, carla, lector, ajeno, group } = await household(app);
        const settlement = await app.seedSettlement({ group, from: beto.user, to: carla.user });
        const path = `/api/v1/liquidacionpagos/${settlement.id}`;
        assert.equal((await app.call("GET", path, lector)).status, 200);
        assert.equal((await app.call("GET", path, ajeno)).status, 403);
        assert.equal((await app.call("GET", `/api/v1/liquidacionpagos/${randomUUID()}`, ajeno)).status, 403);
        assert.equal((await app.call("GET", "/api/v1/liquidacionpagos/1", ajeno)).status, 403);
        const admin = await app.actor(UserRole.HOUSEHOLD_ADMIN);
        assert.equal((await app.call("GET", "/api/v1/liquidacionpagos/1", admin)).status, 404);
        assert.equal((await app.call("GET", path)).status, 401);
    });
});

void test("editar notas y monto solo mientras está pendiente, por el deudor o el administrador; status en el cuerpo da 400", async () => {
    await withEntities(async (app) => {
        const { ana, beto, carla, lector, group } = await household(app);
        const settlement = await app.seedSettlement({ group, from: beto.user, to: carla.user });
        const path = `/api/v1/liquidacionpagos/${settlement.id}`;

        const edited = await app.call("PATCH", path, beto, { notes: "Hecho", amountInCents: 900 });
        assert.equal(edited.status, 200);
        assert.deepEqual([edited.body.notes, edited.body.amountInCents], ["Hecho", 900]);
        assert.equal((await app.call("PATCH", path, beto, { notes: null })).body.notes, null);
        assert.equal((await app.call("PATCH", path, ana, { amountInCents: 5 })).status, 200);
        assert.equal((await app.call("PATCH", path, carla, { amountInCents: 5 })).status, 403);
        assert.equal((await app.call("PATCH", path, lector, { amountInCents: 5 })).status, 403);
        for (const body of [
            {},
            { status: "VERIFIED_SETTLED" },
            { paidAt: "2026-11-01T00:00:00Z" },
            { amountInCents: 0 },
        ]) {
            assert.equal((await app.call("PATCH", path, beto, body)).status, 400, JSON.stringify(body));
        }

        for (const status of [
            SettlementStatus.NOTIFIED,
            SettlementStatus.PAID_UNDER_REVIEW,
            SettlementStatus.VERIFIED_SETTLED,
            SettlementStatus.CANCELLED,
        ]) {
            await withStatus(app, settlement, status);
            assert.equal((await app.call("PATCH", path, beto, { notes: "x" })).status, 409, status);
        }
    });
});

void test("ningún camino cambia el estado de una liquidación", async () => {
    await withEntities(async (app) => {
        const { beto, carla, group } = await household(app);
        const settlement = await app.seedSettlement({ group, from: beto.user, to: carla.user });
        const path = `/api/v1/liquidacionpagos/${settlement.id}`;
        await app.call("PATCH", path, beto, { notes: "a", amountInCents: 10 });
        await app.call("PATCH", path, beto, { status: "NOTIFIED" });
        const stored = await app.repos.settlementRepository.findById(settlement.id);
        assert.ok(stored);
        assert.equal(stored.status, SettlementStatus.CALCULATED_PENDING);
        assert.equal(stored.paidAt, null);
        assert.equal(stored.verifiedAt, null);
    });
});

void test("borrar solo es posible en estado pendiente o cancelada; es lógico: 204 y después 404", async () => {
    await withEntities(async (app) => {
        const { beto, carla, lector, group } = await household(app);
        const blocked = [
            SettlementStatus.NOTIFIED,
            SettlementStatus.PAID_UNDER_REVIEW,
            SettlementStatus.VERIFIED_SETTLED,
        ];
        for (const status of blocked) {
            const settlement = await app.seedSettlement({ group, from: beto.user, to: carla.user });
            await withStatus(app, settlement, status);
            assert.equal(
                (await app.call("DELETE", `/api/v1/liquidacionpagos/${settlement.id}`, beto)).status,
                409,
                status,
            );
        }
        const pending = await app.seedSettlement({ group, from: beto.user, to: carla.user });
        const cancelled = await app.seedSettlement({ group, from: beto.user, to: carla.user });
        await withStatus(app, cancelled, SettlementStatus.CANCELLED);

        assert.equal((await app.call("DELETE", `/api/v1/liquidacionpagos/${pending.id}`, lector)).status, 403);
        assert.equal((await app.call("DELETE", `/api/v1/liquidacionpagos/${pending.id}`, carla)).status, 403);
        for (const settlement of [pending, cancelled]) {
            const path = `/api/v1/liquidacionpagos/${settlement.id}`;
            assert.equal((await app.call("DELETE", path, beto)).status, 204);
            for (const method of ["GET", "PATCH", "DELETE"]) {
                const reply = await app.call(method, path, beto, method === "PATCH" ? { notes: "x" } : undefined);
                assert.equal(reply.status, 404, method);
            }
        }
        const list = await app.call("GET", `/api/v1/liquidacionpagos?grupo=${group.id}`, beto);
        assert.equal(list.body.total, blocked.length);
    });
});

void test("los métodos no admitidos de liquidaciones responden 405 con Allow tras autorizar", async () => {
    await withEntities(async (app) => {
        const { beto } = await household(app);
        const reply = await app.call("PUT", "/api/v1/liquidacionpagos", beto, {});
        assert.equal(reply.status, 405);
        assert.equal(reply.headers.get("allow"), "GET, HEAD, POST");
        assert.equal((await app.call("POST", `/api/v1/liquidacionpagos/${randomUUID()}`, beto, {})).status, 405);
        assert.equal((await app.call("PUT", "/api/v1/liquidacionpagos")).status, 401);
    });
});
