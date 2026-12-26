import { test } from "node:test";
import assert from "node:assert/strict";
import { errorCode } from "./support/entities-support.js";
import type { Body, Reply } from "./support/entities-support.js";
import { ACCOUNTS, withRecurringWorld } from "./support/recurring-payment-http.js";

const detailFields = (reply: Reply): string[] =>
    [...new Set(((reply.body.error as Body).details as { field: string }[]).map((detail) => detail.field))].sort();

const PAID_AT = "2026-12-12T18:00:00.000Z";
const movement = (extra: Body = {}): Body => ({
    type: "EXPENSE",
    amountInCents: 1000,
    description: "Compra",
    date: PAID_AT,
    ...extra,
});

void test("R10: crear un movimiento sin postedDate lo deja en null y con las claves de vinculo en null", async () => {
    await withRecurringWorld(async (world, app) => {
        const accountId = await world.account(world.ana);
        await world.fund(world.ana, accountId);
        const reply = await app.call("POST", `${ACCOUNTS}/${accountId}/movimientos`, world.ana, movement());
        assert.equal(reply.status, 201);
        assert.equal(reply.body.postedDate, null);
        assert.equal(reply.body.recurringPaymentId, null);
        assert.equal(reply.body.occurrenceDate, null);
    });
});

void test("R10: crear con postedDate lo guarda y GET y el listado lo reflejan; un ingreso tambien lo admite", async () => {
    await withRecurringWorld(async (world, app) => {
        const accountId = await world.account(world.ana);
        await world.fund(world.ana, accountId);
        const created = await app.call(
            "POST",
            `${ACCOUNTS}/${accountId}/movimientos`,
            world.ana,
            movement({ postedDate: "2026-12-16" }),
        );
        assert.equal(created.status, 201);
        assert.equal(created.body.postedDate, "2026-12-16");
        const detail = await app.call(
            "GET",
            `${ACCOUNTS}/${accountId}/movimientos/${String(created.body.id)}`,
            world.ana,
        );
        assert.equal(detail.body.postedDate, "2026-12-16");
        const income = await app.call(
            "POST",
            `${ACCOUNTS}/${accountId}/movimientos`,
            world.ana,
            movement({ type: "INCOME", postedDate: "2026-12-13" }),
        );
        assert.equal(income.status, 201);
        assert.equal(income.body.postedDate, "2026-12-13");
        const list = await app.call("GET", `${ACCOUNTS}/${accountId}/movimientos?limit=100`, world.ana);
        const found = (list.body.data as Body[]).find((row) => row.id === created.body.id);
        assert.equal(found?.postedDate, "2026-12-16");
    });
});

void test("R10: postedDate igual, +30 dias se aceptan; -1 y +31 dan 400 y no crean nada", async () => {
    await withRecurringWorld(async (world, app) => {
        const accountId = await world.account(world.ana);
        await world.fund(world.ana, accountId);
        for (const postedDate of ["2026-12-12", "2027-01-11"]) {
            const reply = await app.call(
                "POST",
                `${ACCOUNTS}/${accountId}/movimientos`,
                world.ana,
                movement({ postedDate }),
            );
            assert.equal(reply.status, 201, postedDate);
        }
        for (const postedDate of ["2026-12-11", "2027-01-12"]) {
            const reply = await app.call(
                "POST",
                `${ACCOUNTS}/${accountId}/movimientos`,
                world.ana,
                movement({ postedDate }),
            );
            assert.equal(reply.status, 400, postedDate);
            assert.equal(errorCode(reply), "invalid_request");
        }
        const list = await app.call("GET", `${ACCOUNTS}/${accountId}/movimientos`, world.ana);
        assert.equal(list.body.total, 3);
    });
});

void test("R10: postedDate mal formado, en una transferencia o con el vinculo de pagos recurrentes da 400", async () => {
    await withRecurringWorld(async (world, app) => {
        const from = await world.account(world.ana);
        const to = await world.account(world.ana, { name: "Otra", type: "DEBIT" });
        await world.fund(world.ana, from);
        const url = `${ACCOUNTS}/${from}/movimientos`;
        const bad = await app.call("POST", url, world.ana, movement({ postedDate: "2026-02-30" }));
        assert.equal(bad.status, 400);
        assert.deepEqual(detailFields(bad), ["postedDate"]);
        const transfer = await app.call(
            "POST",
            url,
            world.ana,
            movement({ type: "TRANSFER", destinationAccountId: to, postedDate: "2026-12-13" }),
        );
        assert.equal(transfer.status, 400);
        const linked = await app.call(
            "POST",
            url,
            world.ana,
            movement({ recurringPaymentId: crypto.randomUUID(), occurrenceDate: "2026-12-12" }),
        );
        assert.equal(linked.status, 400);
        assert.deepEqual(detailFields(linked), ["occurrenceDate", "recurringPaymentId"]);
    });
});

void test("R10: PUT fija, corrige y, al omitirlo, anula postedDate", async () => {
    await withRecurringWorld(async (world, app) => {
        const accountId = await world.account(world.ana);
        await world.fund(world.ana, accountId);
        const created = await app.call(
            "POST",
            `${ACCOUNTS}/${accountId}/movimientos`,
            world.ana,
            movement({ postedDate: "2026-12-16" }),
        );
        const url = `${ACCOUNTS}/${accountId}/movimientos/${String(created.body.id)}`;
        const put = (extra: Body = {}) => app.call("PUT", url, world.ana, { ...movement(), accountId, ...extra });
        const fixed = await put({ postedDate: "2026-12-14" });
        assert.equal(fixed.status, 200);
        assert.equal(fixed.body.postedDate, "2026-12-14");
        assert.equal((await app.call("GET", url, world.ana)).body.postedDate, "2026-12-14");
        const omitted = await put();
        assert.equal(omitted.body.postedDate, null);
        const cleared = await put({ postedDate: null });
        assert.equal(cleared.body.postedDate, null);
        assert.equal((await put({ postedDate: "2026-12-11" })).status, 400);
        assert.equal((await put({ postedDate: "2027-01-12" })).status, 400);
        assert.equal((await put({ recurringPaymentId: crypto.randomUUID() })).status, 400);
    });
});

void test("R10: PUT que convierte en transferencia un movimiento con postedDate da 400", async () => {
    await withRecurringWorld(async (world, app) => {
        const accountId = await world.account(world.ana);
        const to = await world.account(world.ana, { name: "Otra", type: "DEBIT" });
        await world.fund(world.ana, accountId);
        const created = await app.call("POST", `${ACCOUNTS}/${accountId}/movimientos`, world.ana, movement());
        const url = `${ACCOUNTS}/${accountId}/movimientos/${String(created.body.id)}`;
        const reply = await app.call("PUT", url, world.ana, {
            ...movement({ type: "TRANSFER", destinationAccountId: to, postedDate: "2026-12-13" }),
            accountId,
        });
        assert.equal(reply.status, 400);
    });
});

void test("R22: el cuerpo antiguo sin los campos nuevos se comporta igual y responde postedDate null", async () => {
    await withRecurringWorld(async (world, app) => {
        const accountId = await world.account(world.ana);
        await world.fund(world.ana, accountId, 5000);
        const reply = await app.call(
            "POST",
            `${ACCOUNTS}/${accountId}/movimientos`,
            world.ana,
            movement({ amountInCents: 2000 }),
        );
        assert.equal(reply.status, 201);
        assert.equal(reply.body.postedDate, null);
        const account = await app.call("GET", `${ACCOUNTS}/${accountId}`, world.ana);
        assert.equal(account.body.balanceInCents, 3000);
    });
});
