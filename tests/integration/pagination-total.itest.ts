import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createMemoryRepositories } from "../helpers.js";
import { PENDING_SETTLEMENT_STATUSES } from "../../src/domain/settlement-status-groups.js";
import { openSeededPerf, type SeededPerf } from "../support/perf-support.js";

let perf: SeededPerf;

before(async () => {
    perf = await openSeededPerf("ci");
});

after(async () => {
    await perf.close();
});

const COUNT = /^\s*SELECT\s+COUNT\(/i;

async function statementsFor<T>(work: () => Promise<T>): Promise<{ result: T; data: number; counts: number }> {
    const { result, statements } = await perf.recorder.record(work);
    const counts = statements.filter((statement) => COUNT.test(statement.query)).length;
    return { result, data: statements.length - counts, counts };
}

void test("una página parcial no cuenta: total es desplazamiento más filas y basta una sentencia", async () => {
    const { expenseRepository } = perf.backend.repos;
    const { averageGroupId } = perf.fixtures;
    const full = await expenseRepository.search({ page: 1, limit: 100, groupId: averageGroupId });
    const lastPage = Math.ceil(full.total / 100);
    const tail = await statementsFor(() =>
        expenseRepository.search({ page: lastPage, limit: 100, groupId: averageGroupId }),
    );
    assert.equal(tail.counts, 0);
    assert.equal(tail.data, 1);
    assert.equal(tail.result.total, full.total);
    assert.equal(tail.result.items.length, full.total - (lastPage - 1) * 100);
});

void test("una página llena cuenta una vez además de leer los datos", async () => {
    const { expenseRepository } = perf.backend.repos;
    const run = await statementsFor(() =>
        expenseRepository.search({ page: 1, limit: 20, groupId: perf.fixtures.averageGroupId }),
    );
    assert.equal(run.data, 1);
    assert.equal(run.counts, 1);
    assert.equal(run.result.items.length, 20);
    const [{ n }] = await perf.dataSource.query<{ n: string }[]>(
        "SELECT count(*) AS n FROM gastos WHERE grupo_id = $1 AND eliminado_en IS NULL",
        [perf.fixtures.averageGroupId],
    );
    assert.equal(run.result.total, Number(n));
});

void test("una página vacía fuera de rango cuenta y devuelve el total exacto; la vacía al inicio no cuenta", async () => {
    const { expenseRepository } = perf.backend.repos;
    const outOfRange = await statementsFor(() =>
        expenseRepository.search({ page: 10_000, limit: 100, groupId: perf.fixtures.averageGroupId }),
    );
    assert.equal(outOfRange.counts, 1);
    assert.equal(outOfRange.result.items.length, 0);
    assert.ok(outOfRange.result.total > 0);

    const empty = await statementsFor(() =>
        expenseRepository.search({ page: 1, limit: 20, groupId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" }),
    );
    assert.equal(empty.counts, 0);
    assert.equal(empty.data, 1);
    assert.deepEqual(empty.result, { items: [], total: 0 });
});

void test("todas las páginas de gastos coinciden con una consulta de referencia y con el adaptador en memoria", async () => {
    const { expenseRepository } = perf.backend.repos;
    const { averageGroupId } = perf.fixtures;
    const reference = await perf.dataSource.query<{ id: string }[]>(
        "SELECT id FROM gastos WHERE grupo_id = $1 AND eliminado_en IS NULL ORDER BY fecha DESC, seq DESC",
        [averageGroupId],
    );
    const memory = createMemoryRepositories();
    const inInsertionOrder = await perf.dataSource.query<{ id: string }[]>(
        "SELECT id FROM gastos WHERE grupo_id = $1 AND eliminado_en IS NULL ORDER BY seq",
        [averageGroupId],
    );
    for (const { id } of inInsertionOrder) {
        const expense = await expenseRepository.findById(id);
        assert.ok(expense);
        await memory.expenseRepository.save(expense);
    }
    const pages = Math.ceil(reference.length / 100) + 1;
    for (let page = 1; page <= pages; page += 1) {
        const query = { page, limit: 100, groupId: averageGroupId };
        const actual = await expenseRepository.search(query);
        const expected = reference.slice((page - 1) * 100, page * 100).map((row) => row.id);
        assert.deepEqual(
            actual.items.map((item) => item.id),
            expected,
            `page ${String(page)}`,
        );
        assert.equal(actual.total, reference.length);
        const inMemory = await memory.expenseRepository.search(query);
        assert.deepEqual(
            inMemory.items.map((item) => item.id),
            expected,
        );
        assert.equal(inMemory.total, reference.length);
    }
});

void test("todas las páginas de liquidaciones pendientes coinciden con la referencia y con memoria", async () => {
    const { settlementRepository } = perf.backend.repos;
    const { averageGroupId } = perf.fixtures;
    const pending = PENDING_SETTLEMENT_STATUSES.map((status) => `'${status}'`).join(", ");
    const where = `grupo_id = $1 AND eliminado_en IS NULL AND estado IN (${pending})`;
    const reference = await perf.dataSource.query<{ id: string }[]>(
        `SELECT id FROM liquidaciones WHERE ${where} ORDER BY creado_en ASC, seq ASC`,
        [averageGroupId],
    );
    const memory = createMemoryRepositories();
    for (const { id } of await perf.dataSource.query<{ id: string }[]>(
        `SELECT id FROM liquidaciones WHERE ${where} ORDER BY seq`,
        [averageGroupId],
    )) {
        const settlement = await settlementRepository.findById(id);
        assert.ok(settlement);
        await memory.settlementRepository.save(settlement);
    }
    const pages = Math.ceil(reference.length / 25) + 1;
    for (let page = 1; page <= pages; page += 1) {
        const query = { page, limit: 25, groupId: averageGroupId, statuses: PENDING_SETTLEMENT_STATUSES };
        const actual = await settlementRepository.search(query);
        const expected = reference.slice((page - 1) * 25, page * 25).map((row) => row.id);
        assert.deepEqual(
            actual.items.map((item) => item.id),
            expected,
            `page ${String(page)}`,
        );
        assert.equal(actual.total, reference.length);
        const inMemory = await memory.settlementRepository.search(query);
        assert.deepEqual(
            inMemory.items.map((item) => item.id),
            expected,
        );
        assert.equal(inMemory.total, reference.length);
    }
});

void test("participaciones, hogares y categorías devuelven el mismo total en la primera página y fuera de rango", async () => {
    const { expenseParticipationRepository, groupRepository, expenseCategoryRepository } = perf.backend.repos;
    const { adminUserId, averageGroupId } = perf.fixtures;
    const listings = [
        (page: number, limit: number) => expenseParticipationRepository.list({ page, limit, groupId: averageGroupId }),
        (page: number, limit: number) => groupRepository.listByMember(adminUserId, { page, limit }),
        (page: number, limit: number) => expenseCategoryRepository.list({ page, limit }),
    ];
    for (const list of listings) {
        const first = await list(1, 5);
        const beyond = await list(10_000, 100);
        assert.equal(beyond.items.length, 0);
        assert.equal(beyond.total, first.total);
        assert.ok(first.total >= first.items.length);
    }
});
