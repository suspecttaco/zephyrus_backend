import { test } from "node:test";
import assert from "node:assert/strict";
import { rows } from "./support/entities-support.js";
import type { Body } from "./support/entities-support.js";
import { withCachedApp } from "./support/cache-http-support.js";
import { investmentHttpWorld, withInvestmentWorld } from "./support/investment-http.js";

const FORBIDDEN_KEYS = ["accountId", "movementId", "balanceInCents", "availableCreditInCents"];

function keysDeep(value: unknown): string[] {
    if (Array.isArray(value)) return value.flatMap(keysDeep);
    if (value !== null && typeof value === "object") {
        return Object.entries(value).flatMap(([key, inner]) => [key, ...keysDeep(inner)]);
    }
    return [];
}

void test("R7: ninguna respuesta de aporte, listado, detalle, eventos ni bitacora contiene cuenta, movimiento ni saldos", async () => {
    await withInvestmentWorld(async (world, app) => {
        const id = String((await world.investment()).id);
        const account = await world.account(world.beto, 5000);
        const contributed = await world.contribute(world.beto, id, { accountId: account.id, amountInCents: 700 });
        const movement = (await app.repos.movementRepository.findByAccount(account.id))[0];
        await world.registerReturn(world.ana, id, { amountInCents: 30 });

        const responses: Body[] = [
            contributed.body,
            (await world.get(world.carla, id)).body,
            (await world.list(world.carla)).body,
            (await world.contributions(world.carla, id)).body,
            (await world.returns(world.carla, id)).body,
            (await app.call("GET", `/api/v1/eventos?grupo=${world.group.id}`, world.carla)).body,
            (await app.call("GET", "/api/v1/bitacora", world.admin)).body,
        ];
        for (const body of responses) {
            const text = JSON.stringify(body);
            for (const key of keysDeep(body)) assert.ok(!FORBIDDEN_KEYS.includes(key), `${key} en ${text}`);
            assert.ok(!text.includes(account.id));
            assert.ok(!text.includes(movement.id));
        }
    });
});

void test("R7, D9: un miembro no ve los movimientos de la cuenta del aportante", async () => {
    await withInvestmentWorld(async (world, app) => {
        const id = String((await world.investment()).id);
        const account = await world.account(world.beto, 1000);
        await world.contribute(world.beto, id, { accountId: account.id, amountInCents: 100 });
        const own = await app.call("GET", `/api/v1/cuentas/${account.id}/movimientos`, world.beto);
        assert.equal((own.body as unknown as { total: number }).total, 1);
        for (const who of [world.carla, world.ana, world.lector]) {
            const reply = await app.call("GET", `/api/v1/cuentas/${account.id}/movimientos`, who);
            assert.equal(reply.status, 404);
            assert.equal((await app.call("GET", `/api/v1/cuentas/${account.id}`, who)).status, 404);
        }
    });
});

void test("D9: el aportante borra su movimiento y el aporte del grupo permanece", async () => {
    await withInvestmentWorld(async (world, app) => {
        const id = String((await world.investment()).id);
        const account = await world.account(world.beto, 1000);
        await world.contribute(world.beto, id, { accountId: account.id, amountInCents: 100 });
        const listing = await app.call("GET", `/api/v1/cuentas/${account.id}/movimientos`, world.beto);
        const [movement] = (listing.body as unknown as { data: Body[] }).data;
        const removed = await app.call(
            "DELETE",
            `/api/v1/cuentas/${account.id}/movimientos/${String(movement.id)}`,
            world.beto,
        );
        assert.equal(removed.status, 204);
        assert.equal(rows((await world.contributions(world.ana, id)).body).length, 1);
        assert.equal((await world.get(world.ana, id)).body.investedInCents, 100);
    });
});

void test("R15: con la capa de cache real el saldo de la cuenta tras aportar no es el obsoleto y las inversiones no se cachean", async () => {
    await withCachedApp({ redis: true }, async (app) => {
        const world = await investmentHttpWorld(app);
        const id = String((await world.investment()).id);
        const account = await world.account(world.beto, 1000);
        assert.equal(await world.balance(world.beto, account.id), 1000);
        assert.equal(await world.balance(world.beto, account.id), 1000);
        const first = await world.contribute(world.beto, id, { accountId: account.id, amountInCents: 400 });
        assert.equal(first.status, 201);
        assert.equal(await world.balance(world.beto, account.id), 600);
        await world.contribute(world.carla, id, {
            accountId: (await world.account(world.carla, 50)).id,
            amountInCents: 50,
        });
        assert.equal((await world.get(world.beto, id)).body.investedInCents, 450);
        assert.equal((await world.list(world.beto)).headers.get("cache-control"), "no-store");
        assert.equal((await world.get(world.beto, id)).headers.get("cache-control"), "no-store");
    });
});

void test("R12, D8: las inversiones no aparecen en el balance, los balances ni las deudas del hogar", async () => {
    await withInvestmentWorld(async (world, app) => {
        const empty = async () => {
            for (const path of ["balance", "balances", "deudas"]) {
                const reply = await app.call("GET", `/api/v1/grupos/${world.group.id}/${path}`, world.ana);
                assert.equal(reply.status, 200, path);
                assert.ok(!JSON.stringify(reply.body).includes("inversion"), path);
            }
            const debts = await app.call("GET", `/api/v1/grupos/${world.group.id}/deudas`, world.ana);
            assert.deepEqual(rows(debts.body), []);
        };
        await empty();
        const id = String((await world.investment()).id);
        const account = await world.account(world.beto, 1000);
        await world.contribute(world.beto, id, { accountId: account.id, amountInCents: 300 });
        await world.registerReturn(world.ana, id, { amountInCents: 40 });
        await empty();
        const nets = await app.call("GET", `/api/v1/grupos/${world.group.id}/balances`, world.ana);
        assert.deepEqual(
            rows(nets.body).map((row) => row.netInCents ?? 0),
            rows(nets.body).map(() => 0),
        );
    });
});
