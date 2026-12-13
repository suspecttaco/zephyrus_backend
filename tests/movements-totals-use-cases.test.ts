import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { ListAccountMovements } from "../src/application/use-cases/list-account-movements.js";
import { ListAllMovements } from "../src/application/use-cases/list-all-movements.js";
import { MovementType } from "../src/domain/enums.js";
import { NotFoundError } from "../src/domain/errors.js";
import { createMemoryRepositories } from "./helpers.js";
import { counting } from "./support/counting-repositories.js";
import { demoContext } from "./support/demo-context.js";
import { seedDebit, seedMovement } from "./support/statement-cycle-world.js";

const OWNER = demoContext().ownerUserId;
const QUERY = { page: 1, limit: 2 };
const DAY = "2026-12-01T18:00:00.000Z";

async function setup() {
    const repos = createMemoryRepositories();
    const debit = await seedDebit(repos, OWNER, "Debito");
    const card = await seedDebit(repos, OWNER, "Tarjeta");
    await seedMovement(repos, { accountId: debit.id, type: MovementType.INCOME, cents: 100_000, date: DAY });
    await seedMovement(repos, { accountId: debit.id, cents: 25_000, date: DAY, description: "Super Walmart" });
    await seedMovement(repos, { accountId: debit.id, cents: 9_900, date: DAY, description: "super barrio" });
    await seedMovement(repos, {
        accountId: debit.id,
        type: MovementType.TRANSFER,
        destinationAccountId: card.id,
        cents: 30_000,
        date: DAY,
    });
    const movementSpy = counting(repos.movementRepository);
    return {
        repos,
        debit,
        card,
        movementSpy,
        all: new ListAllMovements(movementSpy.repo, repos.accountRepository),
        single: new ListAccountMovements(movementSpy.repo, repos.accountRepository),
    };
}

void test("R5 R7: con includeTotals el listado global llama a totals una vez y total es la suma de los conteos", async () => {
    const { all, movementSpy } = await setup();
    const result = await all.execute({ context: demoContext(), query: QUERY, includeTotals: true });
    assert.deepEqual(result.totals, {
        incomeInCents: 100_000,
        expenseInCents: 34_900,
        transferInCents: 30_000,
        netInCents: 65_100,
        incomeCount: 1,
        expenseCount: 2,
        transferCount: 1,
    });
    assert.equal(result.page.total, 4);
    assert.equal(result.page.items.length, 2);
    assert.deepEqual(movementSpy.calls, { searchByAccounts: 1, totals: 1 });
});

void test("R7: sin includeTotals o con false no se llama a totals y no hay clave totals", async () => {
    const { all, single, debit, movementSpy } = await setup();
    const omitted = await all.execute({ context: demoContext(), query: QUERY });
    const off = await all.execute({ context: demoContext(), query: QUERY, includeTotals: false });
    const byAccount = await single.execute({
        accountId: debit.id,
        context: demoContext(),
        query: QUERY,
        includeTotals: false,
    });
    assert.equal("totals" in omitted, false);
    assert.equal("totals" in off, false);
    assert.equal("totals" in byAccount, false);
    assert.equal(movementSpy.calls.totals, undefined);
});

void test("R5 R6: por cuenta, totals recibe solo el filtro y cuenta la transferencia entrante una vez", async () => {
    const { single, card, debit, movementSpy } = await setup();
    const incoming = await single.execute({
        accountId: card.id,
        context: demoContext(),
        query: { ...QUERY, page: 9, sortBy: "amountInCents", order: "asc" },
        includeTotals: true,
    });
    assert.ok(incoming.totals);
    assert.equal(incoming.totals.transferCount, 1);
    assert.equal(incoming.totals.transferInCents, 30_000);
    assert.equal(incoming.page.total, 1);
    assert.equal(incoming.page.items.length, 0);

    const filtered = await single.execute({
        accountId: debit.id,
        context: demoContext(),
        query: { ...QUERY, q: "SUPER", type: MovementType.EXPENSE },
        includeTotals: true,
    });
    assert.ok(filtered.totals);
    assert.equal(filtered.totals.expenseInCents, 34_900);
    assert.equal(filtered.totals.netInCents, -34_900);
    assert.equal(filtered.page.total, 2);
    assert.deepEqual(movementSpy.calls, { search: 2, totals: 2 });
});

void test("R7: con 5000 movimientos los totales salen de una sola agregación, sin lecturas por página", async () => {
    const { repos, all, debit, movementSpy } = await setup();
    for (let index = 0; index < 5_000; index += 1) {
        await seedMovement(repos, { accountId: debit.id, cents: 10, date: DAY, description: `lote ${String(index)}` });
    }
    const result = await all.execute({ context: demoContext(), query: { page: 1, limit: 1 }, includeTotals: true });
    assert.ok(result.totals);
    assert.equal(result.totals.expenseCount, 5_002);
    assert.equal(result.totals.expenseInCents, 34_900 + 50_000);
    assert.equal(result.page.total, 5_004);
    assert.deepEqual(movementSpy.calls, { searchByAccounts: 1, totals: 1 });
});

void test("R8: una cuenta ajena o inexistente lanza NotFoundError antes de leer movimientos o totales", async () => {
    const { repos, all, single, movementSpy } = await setup();
    const stranger = await seedDebit(repos, randomUUID(), "Ajena");
    for (const accountId of [stranger.id, randomUUID()]) {
        await assert.rejects(
            single.execute({ accountId, context: demoContext(), query: { ...QUERY, q: "x" }, includeTotals: true }),
            NotFoundError,
        );
        await assert.rejects(
            all.execute({
                context: demoContext(),
                accountIds: [accountId],
                query: { ...QUERY, q: "x" },
                includeTotals: true,
            }),
            NotFoundError,
        );
    }
    assert.deepEqual(movementSpy.calls, {});
});
