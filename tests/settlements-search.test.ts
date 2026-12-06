import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { SettlementPayment } from "../src/domain/entities/settlement-payment.js";
import { GroupRole, SettlementStatus, UserRole } from "../src/domain/enums.js";
import { Money } from "../src/domain/value-objects/money.js";
import { withEntities } from "./support/entities-support.js";
import type { Body, EntitiesApp } from "./support/entities-support.js";
import { errorCode, rows } from "./support/entities-support.js";

const PAID = new Date("2026-03-01T00:00:00Z");

const SEEDS = [
    { status: SettlementStatus.NOTIFIED, amount: 300, createdAt: "2026-03-01T00:00:01Z" },
    { status: SettlementStatus.CALCULATED_PENDING, amount: 100, createdAt: "2026-03-01T00:00:02Z" },
    { status: SettlementStatus.VERIFIED_SETTLED, amount: 500, createdAt: "2026-03-01T00:00:03Z" },
    { status: SettlementStatus.PAID_UNDER_REVIEW, amount: 200, createdAt: "2026-03-01T00:00:04Z" },
    { status: SettlementStatus.CANCELLED, amount: 400, createdAt: "2026-03-01T00:00:05Z" },
] as const;

async function scenario(app: EntitiesApp) {
    const ana = await app.actor();
    const beto = await app.actor();
    const lector = await app.actor(UserRole.READER);
    const ajeno = await app.actor();
    const admin = await app.actor(UserRole.HOUSEHOLD_ADMIN);
    const group = await app.seedGroup(ana.user, [
        [beto.user, GroupRole.MEMBER],
        [lector.user, GroupRole.READER],
    ]);
    const other = await app.seedGroup(ajeno.user, [[ana.user, GroupRole.MEMBER]]);
    const names = new Map<string, string>();
    for (const [index, seed] of SEEDS.entries()) {
        const closed = seed.status === SettlementStatus.VERIFIED_SETTLED;
        const settlement = SettlementPayment.restore({
            id: randomUUID(),
            groupId: group.id,
            fromUserId: index % 2 === 0 ? beto.user.id : ana.user.id,
            toUserId: index % 2 === 0 ? ana.user.id : beto.user.id,
            amount: Money.fromCents(seed.amount),
            status: seed.status,
            notes: null,
            paidAt: closed || seed.status === SettlementStatus.PAID_UNDER_REVIEW ? PAID : null,
            verifiedAt: closed ? PAID : null,
            createdAt: new Date(seed.createdAt),
            updatedAt: new Date(seed.createdAt),
            deletedAt: null,
        });
        names.set(settlement.id, seed.status);
        await app.repos.settlementRepository.save(settlement);
    }
    const gone = SettlementPayment.create({
        id: randomUUID(),
        groupId: group.id,
        fromUserId: beto.user.id,
        toUserId: ana.user.id,
        amountInCents: 1,
    });
    await app.repos.settlementRepository.save(gone);
    await app.repos.settlementRepository.softDelete(gone.id, new Date());
    await app.repos.settlementRepository.save(
        SettlementPayment.create({
            id: randomUUID(),
            groupId: other.id,
            fromUserId: ana.user.id,
            toUserId: ajeno.user.id,
            amountInCents: 7,
        }),
    );
    const statuses = (body: Body): string[] => rows(body).map((row) => String(row.status));
    const list = (query: string, who = ana, path = "liquidacionpagos") =>
        app.call("GET", `/api/v1/${path}?grupo=${group.id}${query}`, who);
    return { ana, beto, lector, ajeno, admin, group, other, statuses, list };
}

const PENDING = ["CALCULATED_PENDING", "NOTIFIED", "PAID_UNDER_REVIEW"];
const CLOSED = ["CANCELLED", "VERIFIED_SETTLED"];

void test("sin pendiente ni status devuelve los cinco estados activos en orden de creación", async () => {
    await withEntities(async (app) => {
        const { list, statuses } = await scenario(app);
        const reply = await list("");
        assert.equal(reply.status, 200);
        assert.deepEqual(
            statuses(reply.body),
            SEEDS.map((seed) => seed.status),
        );
        assert.deepEqual([reply.body.page, reply.body.limit, reply.body.total, reply.body.totalPages], [1, 20, 5, 1]);
        assert.equal(reply.headers.get("cache-control"), "no-store");
    });
});

void test("pendiente=true devuelve las tres deudas vivas y pendiente=false las dos cerradas", async () => {
    await withEntities(async (app) => {
        const { list, statuses } = await scenario(app);
        const pending = await list("&pendiente=true");
        assert.deepEqual(statuses(pending.body).sort(), PENDING);
        assert.equal(pending.body.total, 3);
        const closed = await list("&pendiente=false");
        assert.deepEqual(statuses(closed.body).sort(), CLOSED);
        assert.equal(closed.body.total, 2);
    });
});

void test("status devuelve un solo estado y se combina con deudor, acreedor y orden", async () => {
    await withEntities(async (app) => {
        const { list, statuses, ana, beto } = await scenario(app);
        for (const status of Object.values(SettlementStatus)) {
            assert.deepEqual(statuses((await list(`&status=${status}`)).body), [status]);
        }
        assert.deepEqual(statuses((await list(`&fromUserId=${beto.user.id}&pendiente=true`)).body), ["NOTIFIED"]);
        assert.equal((await list(`&toUserId=${ana.user.id}&pendiente=false`)).body.total, 2);
        assert.equal((await list(`&fromUserId=${randomUUID()}`)).body.total, 0);
    });
});

void test("sortBy y order ordenan por monto, estado por punto de código, creación e id", async () => {
    await withEntities(async (app) => {
        const { list, statuses } = await scenario(app);
        const amounts = async (query: string) => rows((await list(query)).body).map((row) => row.amountInCents);
        assert.deepEqual(await amounts("&sortBy=amountInCents&order=ASC"), [100, 200, 300, 400, 500]);
        assert.deepEqual(await amounts("&sortBy=amountInCents&order=DESC"), [500, 400, 300, 200, 100]);
        assert.deepEqual(statuses((await list("&sortBy=status&order=ASC")).body), [
            "CALCULATED_PENDING",
            "CANCELLED",
            "NOTIFIED",
            "PAID_UNDER_REVIEW",
            "VERIFIED_SETTLED",
        ]);
        assert.deepEqual(statuses((await list("&sortBy=status&order=desc&pendiente=true")).body), [
            "PAID_UNDER_REVIEW",
            "NOTIFIED",
            "CALCULATED_PENDING",
        ]);
        assert.deepEqual(await amounts("&sortBy=createdAt&order=DESC"), [400, 200, 500, 100, 300]);
        const ids = rows((await list("&sortBy=id&order=ASC")).body).map((row) => String(row.id));
        assert.deepEqual(ids, [...ids].sort());
    });
});

void test("la paginación de liquidaciones conserva total y totalPages y vacía las páginas fuera de rango", async () => {
    await withEntities(async (app) => {
        const { list } = await scenario(app);
        const pages = [await list("&limit=2&page=1"), await list("&limit=2&page=2"), await list("&limit=2&page=3")];
        assert.deepEqual(
            pages.map((page) => rows(page.body).length),
            [2, 2, 1],
        );
        for (const page of pages) assert.deepEqual([page.body.total, page.body.totalPages], [5, 3]);
        const beyond = await list("&limit=2&page=9");
        assert.deepEqual([beyond.status, rows(beyond.body).length, beyond.body.total], [200, 0, 5]);
        const filtered = await list("&pendiente=true&limit=2&page=2");
        assert.deepEqual([rows(filtered.body).length, filtered.body.total, filtered.body.totalPages], [1, 3, 2]);
    });
});

void test("una consulta mal formada responde 400 y pendiente con status es incompatible", async () => {
    await withEntities(async (app) => {
        const { list, ana, group } = await scenario(app);
        for (const query of [
            "&pendiente=true&status=NOTIFIED",
            "&pendiente=false&status=CANCELLED",
            "&pendiente=1",
            "&pendiente=TRUE",
            "&pendiente=",
            "&pendiente=true&pendiente=false",
            "&status=PAGADA",
            "&fromUserId=1",
            "&toUserId=1",
            "&sortBy=notes",
            "&sortBy=status;DROP",
            "&order=up",
            "&limit=0",
            "&limit=101",
            "&page=0",
            "&x=1",
        ]) {
            for (const path of ["liquidacionpagos", "liquidaciones"]) {
                const reply = await list(query, ana, path);
                assert.equal(reply.status, 400, `${path}${query}`);
                assert.equal(errorCode(reply), "invalid_request");
            }
        }
        for (const path of [
            "/api/v1/liquidacionpagos",
            `/api/v1/liquidacionpagos?groupId=${group.id}`,
            "/api/v1/liquidaciones?grupo=1",
        ]) {
            assert.equal((await app.call("GET", path, ana)).status, 400, path);
        }
    });
});

void test("el orden de validación y los roles son los mismos en ambas rutas", async () => {
    await withEntities(async (app) => {
        const { ana, lector, ajeno, admin, group, other, list } = await scenario(app);
        for (const path of ["liquidacionpagos", "liquidaciones"]) {
            assert.equal((await app.call("GET", `/api/v1/${path}?grupo=${group.id}`)).status, 401, path);
            assert.equal((await app.call("GET", `/api/v1/${path}?grupo=1`)).status, 401, path);
            assert.equal((await list("", lector, path)).status, 200, path);
            assert.equal((await list("", ana, path)).status, 200, path);
            assert.equal((await list("", admin, path)).status, 200, path);
            assert.equal((await list("", ajeno, path)).status, 403, path);
            assert.equal((await app.call("GET", `/api/v1/${path}?grupo=${randomUUID()}`, ajeno)).status, 403, path);
            assert.equal((await app.call("GET", `/api/v1/${path}?grupo=${other.id}&limit=0`, ana)).status, 400, path);
            assert.equal((await app.call("GET", `/api/v1/${path}?grupo=${randomUUID()}`, admin)).status, 404, path);
            assert.equal((await app.call("GET", `/api/v1/${path}?grupo=1`, admin)).status, 400, path);
        }
    });
});
