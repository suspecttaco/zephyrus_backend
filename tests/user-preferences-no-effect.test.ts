import { test } from "node:test";
import assert from "node:assert/strict";
import type { Actor, EntitiesApp, Reply } from "./support/entities-support.js";
import { withPreferencesWorld } from "./support/user-preferences-http.js";
import type { PreferencesWorld } from "./support/user-preferences-http.js";

const ACCOUNTS = "/api/v1/cuentas";

async function seedFinances(app: EntitiesApp, who: Actor): Promise<string> {
    const debit = await app.call("POST", ACCOUNTS, who, { name: "Debito", type: "DEBIT" });
    assert.equal(debit.status, 201);
    const accountId = String(debit.body.id);
    const income = await app.call("POST", `${ACCOUNTS}/${accountId}/movimientos`, who, {
        type: "INCOME",
        amountInCents: 250_075,
        description: "Nomina",
        date: "2026-12-01T18:00:00.000Z",
    });
    assert.equal(income.status, 201);
    const expense = await app.call("POST", `${ACCOUNTS}/${accountId}/movimientos`, who, {
        type: "EXPENSE",
        amountInCents: 12_345,
        description: "Super",
        date: "2026-12-05T18:00:00.000Z",
        category: "GROCERIES",
    });
    assert.equal(expense.status, 201);
    const card = await app.call("POST", ACCOUNTS, who, {
        name: "Tarjeta",
        type: "CREDIT",
        creditLimitInCents: 1_000_000,
        cutOffDay: 15,
        paymentDueDays: 20,
    });
    assert.equal(card.status, 201);
    return accountId;
}

// Todo lo que el usuario ve y que depende de montos, textos o errores; las respuestas deben ser idénticas byte a byte.
async function observe(world: PreferencesWorld, accountId: string): Promise<string[]> {
    const { app, ana } = world;
    const calls: [string, string, unknown?][] = [
        ["GET", ACCOUNTS],
        ["GET", `${ACCOUNTS}/${accountId}`],
        ["GET", `${ACCOUNTS}/${accountId}/movimientos`],
        ["GET", `/api/v1/cuentas/${accountId}/resumen`],
        ["GET", "/api/v1/cuentas/cortes"],
        ["GET", "/api/v1/reportes/mensual?mes=2026-12"],
        ["GET", "/api/v1/categoriagastos"],
        ["GET", "/api/v1/notificaciones"],
        ["GET", `${ACCOUNTS}/00000000-0000-4000-8000-000000000000`],
        ["POST", `${ACCOUNTS}/${accountId}/movimientos`, { type: "EXPENSE", amountInCents: -1 }],
        ["POST", ACCOUNTS, { name: "", type: "NOPE" }],
        ["PATCH", `/api/v1/usuarios/${ana.user.id}`, { name: "" }],
    ];
    const seen: string[] = [];
    for (const [method, path, body] of calls) {
        const reply: Reply = await app.call(method, path, ana, body);
        seen.push(`${method} ${path} ${String(reply.status)} ${JSON.stringify(reply.body)}`);
    }
    return seen;
}

void test("R8: con USD y con otro locale cuentas, movimientos, resumen, cortes, reportes, categorías, notificaciones y errores no cambian", async () => {
    await withPreferencesWorld(async (world, app) => {
        const accountId = await seedFinances(app, world.ana);
        const baseline = await observe(world, accountId);
        assert.ok(baseline.some((line) => line.includes("250075")));

        await world.set(world.ana, { currency: "USD" });
        assert.deepEqual(await observe(world, accountId), baseline);

        for (const locale of ["en-US", "pt-BR", "es-ES"]) {
            await world.set(world.ana, { locale, currency: "EUR", theme: "DARK" });
            assert.deepEqual(await observe(world, accountId), baseline, locale);
        }
    });
});

void test("R8: ningún DTO financiero incluye moneda, locale ni tema y los montos siguen siendo centavos enteros", async () => {
    await withPreferencesWorld(async (world, app) => {
        const accountId = await seedFinances(app, world.ana);
        await world.set(world.ana, { currency: "USD", locale: "en-US" });
        const account = await app.call("GET", `${ACCOUNTS}/${accountId}`, world.ana);
        assert.equal(account.body.balanceInCents, 250_075 - 12_345);
        assert.ok(Number.isInteger(account.body.balanceInCents));
        for (const path of [
            ACCOUNTS,
            `${ACCOUNTS}/${accountId}`,
            `${ACCOUNTS}/${accountId}/movimientos`,
            `/api/v1/cuentas/${accountId}/resumen`,
            "/api/v1/reportes/mensual?mes=2026-12",
        ]) {
            const text = JSON.stringify((await app.call("GET", path, world.ana)).body).toLowerCase();
            for (const forbidden of ["currency", "locale", "theme", "moneda"]) {
                assert.ok(!text.includes(forbidden), `${path} contiene ${forbidden}`);
            }
        }
    });
});

void test("R8: las preferencias de otro usuario tampoco alteran lo que ve un tercero", async () => {
    await withPreferencesWorld(async (world, app) => {
        const accountId = await seedFinances(app, world.ana);
        const baseline = await observe(world, accountId);
        await world.set(world.beto, { currency: "GBP", locale: "en-GB" });
        assert.deepEqual(await observe(world, accountId), baseline);
    });
});
