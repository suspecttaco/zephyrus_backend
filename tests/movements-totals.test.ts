import { test } from "node:test";
import assert from "node:assert/strict";
import { MovementCategory, MovementType } from "../src/domain/enums.js";
import type { Body } from "./support/entities-support.js";
import { seedDebit, seedMovement, withCycleWorld } from "./support/statement-cycle-world.js";

const ALL = "/api/v1/movimientos";
const own = (accountId: string): string => `/api/v1/cuentas/${accountId}/movimientos`;

const ZERO = {
    incomeInCents: 0,
    expenseInCents: 0,
    transferInCents: 0,
    netInCents: 0,
    incomeCount: 0,
    expenseCount: 0,
    transferCount: 0,
};

async function seedWorld(world: Parameters<Parameters<typeof withCycleWorld>[0]>[0]) {
    const { app, ana, beto } = world;
    const debit = await seedDebit(app.repos, ana.user.id, "Debito");
    const card = await seedDebit(app.repos, ana.user.id, "Tarjeta");
    const seed = (props: Parameters<typeof seedMovement>[1]) => seedMovement(app.repos, props);
    await seed({
        accountId: debit.id,
        type: MovementType.INCOME,
        cents: 100_000,
        date: "2026-12-01T18:00:00.000Z",
        description: "Nómina diciembre",
    });
    await seed({
        accountId: debit.id,
        cents: 25_000,
        category: MovementCategory.GROCERIES,
        date: "2026-12-02T18:00:00.000Z",
        description: "Super Walmart",
    });
    await seed({
        accountId: debit.id,
        cents: 9_900,
        category: MovementCategory.GROCERIES,
        date: "2026-12-03T18:00:00.000Z",
        description: "super barrio",
    });
    await seed({
        accountId: debit.id,
        type: MovementType.TRANSFER,
        destinationAccountId: card.id,
        cents: 30_000,
        date: "2026-12-04T18:00:00.000Z",
        description: "Abono tarjeta",
    });
    const victim = await seedDebit(app.repos, beto.user.id, "Ajena");
    await seed({
        accountId: victim.id,
        cents: 7_000_000,
        date: "2026-12-02T18:00:00.000Z",
        description: "super ajeno",
    });
    return { debit, card };
}

const totalsOf = (body: Body): unknown => body.totals;

void test("R5 R4: includeTotals agrega totals con las siete claves y total = suma de conteos, en el global", async () => {
    await withCycleWorld(async (world) => {
        await seedWorld(world);
        const reply = await world.app.call("GET", `${ALL}?includeTotals=true`, world.ana);
        assert.equal(reply.status, 200);
        assert.deepEqual(Object.keys(reply.body).sort(), ["data", "limit", "page", "total", "totalPages", "totals"]);
        assert.deepEqual(reply.body.totals, {
            incomeInCents: 100_000,
            expenseInCents: 34_900,
            transferInCents: 30_000,
            netInCents: 65_100,
            incomeCount: 1,
            expenseCount: 2,
            transferCount: 1,
        });
        assert.equal(reply.body.total, 4);
        assert.deepEqual(Object.keys(reply.body.totals as Body).sort(), Object.keys(ZERO).sort());
    });
});

void test("R4: sin includeTotals o con false el cuerpo no tiene totals y otros valores responden 400", async () => {
    await withCycleWorld(async (world) => {
        const { debit } = await seedWorld(world);
        const { app, ana } = world;
        const plain = await app.call("GET", ALL, ana);
        for (const path of [ALL, own(debit.id)]) {
            const off = await app.call("GET", `${path}?includeTotals=false`, ana);
            assert.equal(off.status, 200);
            assert.equal("totals" in off.body, false);
            for (const bad of ["TRUE", "1", "yes", ""]) {
                const reply = await app.call("GET", `${path}?includeTotals=${bad}`, ana);
                assert.equal(reply.status, 400, bad);
                assert.deepEqual(
                    (reply.body.error as { details: { field: string }[] }).details.map((detail) => detail.field),
                    ["includeTotals"],
                );
            }
        }
        assert.equal("totals" in plain.body, false);
        assert.deepEqual((await app.call("GET", `${ALL}?includeTotals=false`, ana)).body, plain.body);
    });
});

void test("R5: los totales cubren todo el filtro y no solo la página; la página 2 no los cambia", async () => {
    await withCycleWorld(async (world) => {
        await seedWorld(world);
        const { app, ana } = world;
        const first = await app.call("GET", `${ALL}?includeTotals=true&limit=1&page=1`, ana);
        const second = await app.call("GET", `${ALL}?includeTotals=true&limit=1&page=2`, ana);
        const beyond = await app.call("GET", `${ALL}?includeTotals=true&limit=1&page=9`, ana);
        assert.equal((first.body.data as unknown[]).length, 1);
        assert.deepEqual(totalsOf(second.body), totalsOf(first.body));
        assert.deepEqual(totalsOf(beyond.body), totalsOf(first.body));
        assert.deepEqual(beyond.body.data, []);
        assert.equal(first.body.total, 4);
        assert.equal(first.body.totalPages, 4);
        const sorted = await app.call("GET", `${ALL}?includeTotals=true&limit=1&sortBy=amountInCents&order=asc`, ana);
        assert.deepEqual(totalsOf(sorted.body), totalsOf(first.body));
    });
});

void test("R6: type, category, from, to y q acotan los totales; el tipo excluido vale 0", async () => {
    await withCycleWorld(async (world) => {
        await seedWorld(world);
        const { app, ana } = world;
        const totals = async (query: string) => (await app.call("GET", `${ALL}?includeTotals=true&${query}`, ana)).body;
        const expenses = await totals("type=EXPENSE");
        assert.deepEqual(expenses.totals, { ...ZERO, expenseInCents: 34_900, netInCents: -34_900, expenseCount: 2 });
        assert.equal(expenses.total, 2);
        assert.deepEqual((await totals("category=GROCERIES")).totals, {
            ...ZERO,
            expenseInCents: 34_900,
            netInCents: -34_900,
            expenseCount: 2,
        });
        const ranged = await totals("from=2026-12-02T18:00:00.000Z&to=2026-12-04T18:00:00.000Z");
        assert.deepEqual(ranged.totals, { ...ZERO, expenseInCents: 34_900, netInCents: -34_900, expenseCount: 2 });
        const searched = await totals("q=SUPER");
        assert.deepEqual(searched.totals, { ...ZERO, expenseInCents: 34_900, netInCents: -34_900, expenseCount: 2 });
        assert.equal(searched.total, 2);
        const combined = await totals("q=super&type=EXPENSE&from=2026-12-03T00:00:00Z");
        assert.deepEqual(combined.totals, { ...ZERO, expenseInCents: 9_900, netInCents: -9_900, expenseCount: 1 });
        const none = await totals("q=inexistente");
        assert.deepEqual(none.totals, ZERO);
        assert.equal(none.total, 0);
        assert.deepEqual(none.data, []);
    });
});

void test("R6: la transferencia entre dos cuentas propias cuenta una vez en el global y una vez en cada cuenta", async () => {
    await withCycleWorld(async (world) => {
        const { debit, card } = await seedWorld(world);
        const { app, ana } = world;
        const global = await app.call("GET", `${ALL}?includeTotals=true&type=TRANSFER`, ana);
        assert.deepEqual([global.body.total, (global.body.totals as Body).transferCount], [1, 1]);
        for (const accountId of [debit.id, card.id]) {
            const reply = await app.call("GET", `${own(accountId)}?includeTotals=true&type=TRANSFER`, ana);
            assert.deepEqual(reply.body.totals, { ...ZERO, transferInCents: 30_000, transferCount: 1 });
            assert.equal(reply.body.total, 1);
        }
        const scoped = await app.call("GET", `${ALL}?includeTotals=true&accountIds=${card.id}`, ana);
        assert.deepEqual(scoped.body.totals, { ...ZERO, transferInCents: 30_000, transferCount: 1 });
        const bothAccounts = await app.call("GET", `${ALL}?includeTotals=true&accountIds=${card.id},${debit.id}`, ana);
        assert.equal((bothAccounts.body.totals as Body).transferCount, 1);
    });
});

void test("R5 R6: el listado por cuenta suma solo esa cuenta con q y rango", async () => {
    await withCycleWorld(async (world) => {
        const { debit, card } = await seedWorld(world);
        const { app, ana } = world;
        const reply = await app.call("GET", `${own(debit.id)}?includeTotals=true&q=super`, ana);
        assert.deepEqual(reply.body.totals, { ...ZERO, expenseInCents: 34_900, netInCents: -34_900, expenseCount: 2 });
        assert.equal(reply.body.total, 2);
        const empty = await app.call("GET", `${own(card.id)}?includeTotals=true&q=super`, ana);
        assert.deepEqual(empty.body.totals, ZERO);
        assert.deepEqual(empty.body.data, []);
        const all = await app.call("GET", `${own(debit.id)}?includeTotals=true&limit=1`, ana);
        assert.equal(all.body.total, 4);
        assert.equal((all.body.totals as Body).incomeInCents, 100_000);
    });
});
