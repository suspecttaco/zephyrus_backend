import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { DataSource } from "typeorm";
import { HouseholdProjectionRunner } from "../../src/application/projections/household-projection-runner.js";
import { DomainEventType } from "../../src/domain/domain-event-types.js";
import type { IEventRepository } from "../../src/domain/repositories/event-repository.js";
import { createPostgresRepositories } from "../../src/infrastructure/postgres/index.js";
import { runRebuildCli } from "../../src/infrastructure/projections/cli/rebuild-cli.js";
import { createPersistence } from "../../src/infrastructure/persistence.js";
import {
    GROUP,
    defineHouseholdProjectionContract,
    expense,
    settlement,
    uid,
} from "../contracts/household-projection-contract.js";
import { spawnTs } from "../support/process-helpers.js";
import { makeEvent } from "../support/domain-events.js";
import { expenseState, settlementState } from "../support/projection-events.js";
import { failingProjection, gate } from "../support/projection-log.js";
import {
    connectTestDataSource,
    createPostgresBackend,
    openTestDataSource,
    resetTables,
    resolveTestDatabase,
} from "./postgres-test-support.js";

type Repos = ReturnType<typeof createPostgresRepositories>;

let dataSource: DataSource;
const extra: DataSource[] = [];

before(async () => {
    dataSource = await openTestDataSource();
});

after(async () => {
    for (const source of extra) await source.destroy();
    await dataSource.destroy();
});

defineHouseholdProjectionContract("postgres", () => createPostgresBackend(dataSource));

async function fresh(): Promise<Repos> {
    await resetTables(dataSource);
    return createPostgresRepositories(dataSource);
}

function runnerFor(repos: Repos, options: { batchSize?: number; log?: () => void } = {}) {
    return new HouseholdProjectionRunner({
        events: repos.eventRepository,
        projection: repos.householdProjectionRepository,
        unitOfWork: repos.unitOfWork,
        log: () => undefined,
        ...options,
    });
}

const append = (repos: Repos, type: DomainEventType, state: Record<string, unknown>, isSettlement = false) => {
    const json = isSettlement ? settlementState(state) : expenseState(state);
    const isDelete = type === DomainEventType.EXPENSE_DELETED || type === DomainEventType.SETTLEMENT_DELETED;
    return repos.unitOfWork.run(() =>
        repos.eventRepository.append(
            makeEvent({ type, groupId: GROUP, before: isDelete ? json : null, after: isDelete ? null : json }),
        ),
    );
};

const createExpense = (repos: Repos, id: string, amountInCents: number) =>
    append(repos, DomainEventType.EXPENSE_CREATED, { id, amountInCents });

async function seed(repos: Repos): Promise<void> {
    await createExpense(repos, uid(10), 100);
    await createExpense(repos, uid(11), 250);
    await repos.unitOfWork.run(() =>
        repos.eventRepository.append(
            makeEvent({ type: DomainEventType.ACCOUNT_CREATED, groupId: null, after: { id: "x" } }),
        ),
    );
    await append(repos, DomainEventType.SETTLEMENT_CREATED, { id: uid(20), amountInCents: 40 }, true);
    await append(repos, DomainEventType.EXPENSE_UPDATED, { id: uid(10), amountInCents: 130 });
    await append(repos, DomainEventType.EXPENSE_DELETED, { id: uid(11), amountInCents: 250 });
}

const summary = (repos: Repos) => repos.householdProjectionRepository.summarize(GROUP, {});

void test("R4: catchUp aplica el log en lotes ordenados y deja el checkpoint en el ultimo evento", async () => {
    const repos = await fresh();
    await seed(repos);
    for (const batchSize of [1, 2, 200]) {
        await repos.householdProjectionRepository.reset();
        const result = await runnerFor(repos, { batchSize }).catchUp();
        assert.deepEqual(result, { applied: 6, checkpoint: 6 }, `batchSize ${String(batchSize)}`);
        const { expenses, settlements } = await summary(repos);
        assert.equal(expenses.count, 1);
        assert.equal(expenses.totalInCents, 130);
        assert.equal(settlements.pendingInCents, 40);
    }
});

void test("R3: con el checkpoint llevado a 0 a mano una nueva puesta al dia da el mismo resumen sin doble conteo", async () => {
    const repos = await fresh();
    await seed(repos);
    const runner = runnerFor(repos);
    await runner.catchUp();
    const before = await summary(repos);
    await dataSource.query(`UPDATE proyecciones_checkpoint SET ultima_seq = 0`);
    assert.equal(await repos.householdProjectionRepository.checkpoint(), 0);
    assert.deepEqual(await runner.catchUp(), { applied: 6, checkpoint: 6 });
    assert.deepEqual(await summary(repos), before);
    const [rows] = await dataSource.query<{ n: string }[]>(`SELECT count(*) AS n FROM proy_gastos`);
    assert.equal(Number(rows.n), 2);
});

void test("R4: un lote que falla a medias revierte filas y checkpoint y el reintento converge", async () => {
    const repos = await fresh();
    await seed(repos);
    const projection = failingProjection(repos.householdProjectionRepository);
    projection.failAtUpsert = 3;
    const runner = new HouseholdProjectionRunner({
        events: repos.eventRepository,
        projection,
        unitOfWork: repos.unitOfWork,
        log: () => undefined,
    });
    await assert.rejects(() => runner.catchUp(), /disk is full/);
    assert.equal(await repos.householdProjectionRepository.checkpoint(), 0);
    const [rows] = await dataSource.query<{ n: string }[]>(
        `SELECT (SELECT count(*) FROM proy_gastos) + (SELECT count(*) FROM proy_liquidaciones) AS n`,
    );
    assert.equal(Number(rows.n), 0);
    projection.failAtUpsert = null;
    assert.deepEqual(await runner.catchUp(), { applied: 6, checkpoint: 6 });
});

void test("R4: tras un reinicio una nueva instancia continua desde el checkpoint persistido", async () => {
    const repos = await fresh();
    await seed(repos);
    await runnerFor(repos).catchUp();
    await createExpense(repos, uid(12), 7);
    const reads: number[] = [];
    const events: IEventRepository = {
        append: (event) => repos.eventRepository.append(event),
        search: (query) => repos.eventRepository.search(query),
        eraseActor: () => Promise.resolve(),
        readAfter: (sequence, limit) => {
            reads.push(sequence);
            return repos.eventRepository.readAfter(sequence, limit);
        },
    };
    const restarted = new HouseholdProjectionRunner({
        events,
        projection: repos.householdProjectionRepository,
        unitOfWork: repos.unitOfWork,
    });
    assert.deepEqual(await restarted.catchUp(), { applied: 1, checkpoint: 7 });
    assert.equal(reads[0], 6);
    assert.equal((await summary(repos)).expenses.totalInCents, 137);
});

void test("R4 sobre Postgres: eventos grabados sin ningun suscriptor se recuperan con una puesta al dia posterior", async () => {
    const repos = await fresh();
    await seed(repos);
    assert.equal((await summary(repos)).expenses.count, 0);
    await runnerFor(repos).catchUp();
    assert.equal((await summary(repos)).expenses.count, 1);
});

void test("R5: dos runners con conexiones distintas sobre el mismo log y 25 escrituras concurrentes dan un resumen exacto", async () => {
    const repos = await fresh();
    const second = await connectTestDataSource();
    extra.push(second);
    const repos2 = createPostgresRepositories(second);
    const runners = [runnerFor(repos, { batchSize: 4 }), runnerFor(repos2, { batchSize: 3 })];
    const amounts = Array.from({ length: 25 }, (_, index) => index + 1);
    let writing = true;
    const pumps = runners.map(async (runner) => {
        while (writing) await runner.catchUp();
    });
    await Promise.all(amounts.map((amount) => createExpense(repos, randomUUID(), amount)));
    writing = false;
    await Promise.all(pumps);
    await Promise.all(runners.map((runner) => runner.catchUp()));
    const { expenses } = await summary(repos);
    assert.equal(expenses.count, 25);
    assert.equal(expenses.totalInCents, 325);
    assert.equal(await repos2.householdProjectionRepository.checkpoint(), 25);
    const [rows] = await dataSource.query<{ n: string }[]>(`SELECT count(*) AS n FROM proy_gastos`);
    assert.equal(Number(rows.n), 25);
});

void test("R5: el candado asesor serializa los lotes: una segunda transaccion espera a que la primera confirme", async () => {
    const repos = await fresh();
    const second = await connectTestDataSource();
    extra.push(second);
    const repos2 = createPostgresRepositories(second);
    const order: string[] = [];
    const hold = gate();
    const first = repos.unitOfWork.run(async () => {
        await repos.householdProjectionRepository.lockCheckpoint();
        order.push("first locked");
        await hold.wait;
        await repos.householdProjectionRepository.advanceCheckpoint(5);
        order.push("first done");
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    const secondRun = repos2.unitOfWork.run(async () => {
        const seen = await repos2.householdProjectionRepository.lockCheckpoint();
        order.push(`second locked sees ${String(seen)}`);
    });
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.deepEqual(order, ["first locked"]);
    hold.release();
    await Promise.all([first, secondRun]);
    assert.deepEqual(order, ["first locked", "first done", "second locked sees 5"]);
});

void test("R7: la reconstruccion sobre Postgres es identica al incremental y descarta filas desfasadas", async () => {
    const repos = await fresh();
    await seed(repos);
    const runner = runnerFor(repos, { batchSize: 2 });
    await runner.catchUp();
    const incremental = await summary(repos);
    await repos.householdProjectionRepository.upsertExpense(expense({ id: uid(99), amountInCents: 9999 }), 500);
    await repos.householdProjectionRepository.upsertSettlement(settlement({ id: uid(98) }), 500);
    assert.deepEqual(await runner.rebuild(), { applied: 6, checkpoint: 6 });
    assert.deepEqual(await summary(repos), incremental);
    assert.equal(await repos.householdProjectionRepository.checkpoint(), 6);
});

void test("R7: un lector concurrente ve el estado previo completo durante la reconstruccion y el nuevo despues", async () => {
    const repos = await fresh();
    await seed(repos);
    await runnerFor(repos).catchUp();
    const stale = expense({ id: uid(99), amountInCents: 4242 });
    await repos.householdProjectionRepository.upsertExpense(stale, 500);
    const before = await summary(repos);
    const reader = await connectTestDataSource();
    extra.push(reader);
    const readerRepos = createPostgresRepositories(reader);
    const hold = gate();
    let reads = 0;
    const events: IEventRepository = {
        append: (event) => repos.eventRepository.append(event),
        search: (query) => repos.eventRepository.search(query),
        eraseActor: () => Promise.resolve(),
        readAfter: async (sequence, limit) => {
            reads += 1;
            if (reads === 2) await hold.wait;
            return repos.eventRepository.readAfter(sequence, limit);
        },
    };
    const runner = new HouseholdProjectionRunner({
        events,
        projection: repos.householdProjectionRepository,
        unitOfWork: repos.unitOfWork,
        batchSize: 2,
    });
    const rebuilding = runner.rebuild();
    for (let attempt = 0; attempt < 100 && reads < 2; attempt += 1)
        await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(reads, 2);
    assert.deepEqual(await readerRepos.householdProjectionRepository.summarize(GROUP, {}), before);
    hold.release();
    await rebuilding;
    const after = await readerRepos.householdProjectionRepository.summarize(GROUP, {});
    assert.equal(after.expenses.totalInCents, 130);
    assert.equal(await readerRepos.householdProjectionRepository.checkpoint(), 6);
});

void test("R7: tras vaciar el log con TRUNCATE ... RESTART IDENTITY catchUp ignora lo nuevo y rebuild lo recupera", async () => {
    const repos = await fresh();
    await seed(repos);
    const runner = runnerFor(repos);
    await runner.catchUp();
    await dataSource.query(`TRUNCATE TABLE eventos_dominio, audit_logs RESTART IDENTITY`);
    await createExpense(repos, uid(30), 11);
    assert.deepEqual(await runner.catchUp(), { applied: 0, checkpoint: 6 });
    assert.equal((await summary(repos)).expenses.totalInCents, 130);
    assert.deepEqual(await runner.rebuild(), { applied: 1, checkpoint: 1 });
    assert.equal((await summary(repos)).expenses.totalInCents, 11);
    await createExpense(repos, uid(31), 4);
    await runner.catchUp();
    assert.equal((await summary(repos)).expenses.totalInCents, 15);
});

void test("R7 sobre Postgres: con el log vacio la reconstruccion deja la proyeccion vacia con checkpoint 0", async () => {
    const repos = await fresh();
    await repos.householdProjectionRepository.upsertExpense(expense({ id: uid(10) }), 3);
    await repos.householdProjectionRepository.advanceCheckpoint(3);
    assert.deepEqual(await runnerFor(repos).rebuild(), { applied: 0, checkpoint: 0 });
    assert.equal(await repos.householdProjectionRepository.checkpoint(), 0);
    assert.equal((await summary(repos)).expenses.count, 0);
});

void test("R7: la CLI real projections:rebuild reconstruye contra la base, imprime aplicados y checkpoint y sale con 0", async () => {
    const repos = await fresh();
    await seed(repos);
    await repos.householdProjectionRepository.upsertExpense(expense({ id: uid(99), amountInCents: 9999 }), 500);
    const target = resolveTestDatabase();
    const run = await spawnTs("src/infrastructure/projections/cli/rebuild.ts", [], {
        PERSISTENCE_DRIVER: "postgres",
        DATABASE_URL: target.url,
        DATABASE_CONNECT_TIMEOUT_MS: "3000",
    }).exited;
    assert.equal(run.code, 0, run.stderr);
    assert.match(run.stdout, /projections:rebuild: applied=6 checkpoint=6/);
    assert.equal((await summary(repos)).expenses.totalInCents, 130);
    const broken = await spawnTs("src/infrastructure/projections/cli/rebuild.ts", [], {
        PERSISTENCE_DRIVER: "postgres",
        DATABASE_URL: "postgres://u:SECRETPASS@127.0.0.1:1/x",
        DATABASE_CONNECT_TIMEOUT_MS: "1000",
    }).exited;
    assert.equal(broken.code, 1);
    assert.ok(!broken.stderr.includes("SECRETPASS"));
    assert.equal((await summary(repos)).expenses.totalInCents, 130);
});

void test("R7: runRebuildCli con la persistencia real usa la unidad de trabajo de Postgres", async () => {
    const repos = await fresh();
    await seed(repos);
    const out: string[] = [];
    const err: string[] = [];
    const code = await runRebuildCli(
        { PERSISTENCE_DRIVER: "postgres", DATABASE_URL: resolveTestDatabase().url },
        { out: (line) => out.push(line), err: (line) => err.push(line) },
        { createPersistence },
    );
    assert.equal(code, 0, err.join("\n"));
    assert.deepEqual(out, ["projections:rebuild: applied=6 checkpoint=6"]);
});

void test("R20: el TRUNCATE de las pruebas incluye las tres tablas de la proyeccion", async () => {
    const tables = dataSource.entityMetadatas.map((metadata) => metadata.tableName);
    for (const table of ["proy_gastos", "proy_liquidaciones", "proyecciones_checkpoint"]) {
        assert.ok(tables.includes(table), table);
    }
    const repos = await fresh();
    await repos.householdProjectionRepository.upsertExpense(expense({ id: uid(10) }), 1);
    await repos.householdProjectionRepository.upsertSettlement(settlement({ id: uid(20) }), 2);
    await repos.householdProjectionRepository.advanceCheckpoint(2);
    await resetTables(dataSource);
    const counts = await dataSource.query<{ n: string }[]>(
        `SELECT (SELECT count(*) FROM proy_gastos) AS n UNION ALL SELECT (SELECT count(*) FROM proy_liquidaciones)
         UNION ALL SELECT (SELECT count(*) FROM proyecciones_checkpoint)`,
    );
    assert.deepEqual(
        counts.map((row) => Number(row.n)),
        [0, 0, 0],
    );
});

void test("R3: el resumen no tiene claves foraneas hacia hogares ni usuarios: sobrevive a borrar el origen", async () => {
    const repos = await fresh();
    await repos.householdProjectionRepository.upsertExpense(
        expense({ id: uid(10), groupId: randomUUID(), paidBy: randomUUID(), categoryId: randomUUID() }),
        1,
    );
    const [row] = await dataSource.query<{ n: string }[]>(`SELECT count(*) AS n FROM proy_gastos`);
    assert.equal(Number(row.n), 1);
});
