import { test } from "node:test";
import assert from "node:assert/strict";
import { PersistenceUnavailableError } from "../src/domain/errors.js";
import { createMemoryRepositories } from "../src/infrastructure/memory/index.js";
import type { Persistence } from "../src/infrastructure/persistence.js";
import { runRebuildCli } from "../src/infrastructure/projections/cli/rebuild-cli.js";
import { GROUP, expense, uid } from "./contracts/household-projection-contract.js";
import { appendExpense, failingProjection } from "./support/projection-log.js";

const ENV = { PERSISTENCE_DRIVER: "postgres", DATABASE_URL: "postgres://u:p@127.0.0.1:1/x" };

function setup() {
    const repos = createMemoryRepositories({ seedCatalog: false });
    const closed: string[] = [];
    const out: string[] = [];
    const err: string[] = [];
    const io = {
        out: (line: string) => out.push(line),
        err: (line: string) => err.push(line),
    };
    const deps = {
        createPersistence: () =>
            Promise.resolve({
                ...repos,
                ping: () => Promise.resolve(),
                poolStats: () => null,
                close: () => {
                    closed.push("persistence");
                    return Promise.resolve();
                },
            } as Persistence),
    };
    return { repos, closed, out, err, io, deps };
}

void test("R7: reconstruye, imprime eventos aplicados y checkpoint final, sale con 0 y cierra la persistencia", async () => {
    const { repos, closed, out, err, io, deps } = setup();
    await appendExpense(repos, { id: uid(10), amountInCents: 100 });
    await appendExpense(repos, { id: uid(11), amountInCents: 50 });
    await repos.householdProjectionRepository.upsertExpense(expense({ id: uid(99), amountInCents: 9999 }), 800);
    await repos.householdProjectionRepository.advanceCheckpoint(800);
    assert.equal(await runRebuildCli(ENV, io, deps), 0);
    assert.deepEqual(out, ["projections:rebuild: applied=2 checkpoint=2"]);
    assert.deepEqual(err, []);
    assert.deepEqual(closed, ["persistence"]);
    const summary = await repos.householdProjectionRepository.summarize(GROUP, {});
    assert.equal(summary.expenses.totalInCents, 150);
    assert.equal(await repos.householdProjectionRepository.checkpoint(), 2);
});

void test("R7: con el log vacio imprime applied=0 checkpoint=0 y sale con 0", async () => {
    const { out, io, deps } = setup();
    assert.equal(await runRebuildCli(ENV, io, deps), 0);
    assert.deepEqual(out, ["projections:rebuild: applied=0 checkpoint=0"]);
});

void test("R7: configuracion invalida o persistencia en memoria salen con 1 sin abrir nada y sin repetir el valor", async () => {
    const { io, out, err } = setup();
    const never = {
        createPersistence: () => Promise.reject(new Error("no debe abrirse")),
    };
    const SENTINEL = "VALUESENTINEL";
    assert.equal(await runRebuildCli({ ...ENV, PROJECTION_BATCH_SIZE: SENTINEL }, io, never), 1);
    assert.equal(await runRebuildCli({ ...ENV, PROJECTION_CATCHUP_INTERVAL_MS: "5" }, io, never), 1);
    assert.equal(await runRebuildCli({ ...ENV, PERSISTENCE_DRIVER: "memory" }, io, never), 1);
    assert.equal(await runRebuildCli({}, io, never), 1);
    assert.deepEqual(out, []);
    assert.match(err[0], /PROJECTION_BATCH_SIZE/);
    assert.match(err[1], /PROJECTION_CATCHUP_INTERVAL_MS/);
    assert.match(err[2], /PERSISTENCE_DRIVER resolves to memory/);
    assert.match(err[3], /PERSISTENCE_DRIVER resolves to memory/);
    assert.ok(!err.join("\n").includes(SENTINEL));
});

void test("R7: una base inaccesible sale con 1, no filtra la contrasena y no toca la proyeccion", async () => {
    const { repos, io, out, err } = setup();
    await repos.householdProjectionRepository.upsertExpense(expense({ id: uid(10) }), 1);
    const code = await runRebuildCli({ ...ENV, DATABASE_URL: "postgres://u:SECRETPASS@127.0.0.1:1/x" }, io, {
        createPersistence: () => Promise.reject(new PersistenceUnavailableError("database unavailable")),
    });
    assert.equal(code, 1);
    assert.deepEqual(out, []);
    assert.match(err[0], /projections:rebuild: database unreachable/);
    assert.ok(!err.join("\n").includes("SECRETPASS"));
    assert.equal((await repos.householdProjectionRepository.summarize(GROUP, {})).expenses.count, 1);
});

void test("R7: un fallo durante la reconstruccion sale con 1, revierte, cierra la persistencia y no imprime el estado", async () => {
    const { repos, closed, out, err, io } = setup();
    await appendExpense(repos, { id: uid(10), amountInCents: 31337 });
    const projection = failingProjection(repos.householdProjectionRepository);
    projection.failAtUpsert = 1;
    const code = await runRebuildCli(ENV, io, {
        createPersistence: () =>
            Promise.resolve({
                ...repos,
                householdProjectionRepository: projection,
                ping: () => Promise.resolve(),
                poolStats: () => null,
                close: () => {
                    closed.push("persistence");
                    return Promise.resolve();
                },
            } as Persistence),
    });
    assert.equal(code, 1);
    assert.deepEqual(out, []);
    assert.ok(err.length >= 1);
    assert.doesNotMatch(err.join("\n"), /31337/);
    assert.deepEqual(closed, ["persistence"]);
    assert.equal((await repos.householdProjectionRepository.summarize(GROUP, {})).expenses.count, 0);
});
