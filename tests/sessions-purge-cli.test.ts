import { test } from "node:test";
import assert from "node:assert/strict";
import type { Persistence } from "../src/infrastructure/persistence.js";
import { runPurgeCli } from "../src/infrastructure/sessions/cli/purge-cli.js";
import { hashRefreshToken } from "../src/domain/refresh-token.js";
import { sessionWorld } from "./support/session-world.js";

const ENV = { PERSISTENCE_DRIVER: "postgres", DATABASE_URL: "postgres://u:p@127.0.0.1:1/x" };

function harness(world: ReturnType<typeof sessionWorld>, options: { failOpen?: boolean } = {}) {
    const out: string[] = [];
    const err: string[] = [];
    const closed: string[] = [];
    const deps = {
        now: world.clock.now,
        createPersistence: () => {
            if (options.failOpen) return Promise.reject(new Error("connection refused"));
            return Promise.resolve({
                ...world.repos,
                ping: () => Promise.resolve(),
                poolStats: () => null,
                close: () => {
                    closed.push("persistence");
                    return Promise.resolve();
                },
            } as Persistence);
        },
    };
    const io = { out: (line: string) => out.push(line), err: (line: string) => err.push(line) };
    return { out, err, closed, deps, io };
}

void test("R12: sessions:purge borra lo vencido, imprime una linea JSON con solo el contador y cierra la persistencia", async () => {
    const world = sessionWorld();
    const user = await world.addUser();
    const old = await world.issuer.issue(user);
    world.clock.advanceDays(8);
    const fresh = await world.issuer.issue(await world.addUser());
    const { out, err, closed, deps, io } = harness(world);

    const code = await runPurgeCli(ENV, io, deps);

    assert.equal(code, 0);
    assert.deepEqual(err, []);
    assert.deepEqual(
        out.map((line) => JSON.parse(line) as unknown),
        [{ command: "sessions:purge", deleted: 1 }],
    );
    assert.deepEqual(closed, ["persistence"]);
    assert.equal(
        await world.repos.refreshSessionRepository.findByHashForUpdate(hashRefreshToken(old.refreshToken)),
        null,
    );
    assert.ok(await world.repos.refreshSessionRepository.findByHashForUpdate(hashRefreshToken(fresh.refreshToken)));
    assert.ok(!out.join("").includes(user.email.toString()));
});

void test("R12: sessions:purge repetido no borra nada mas (idempotente)", async () => {
    const world = sessionWorld();
    const user = await world.addUser();
    await world.issuer.issue(user);
    world.clock.advanceDays(8);
    const first = harness(world);
    await runPurgeCli(ENV, first.io, first.deps);
    const second = harness(world);
    assert.equal(await runPurgeCli(ENV, second.io, second.deps), 0);
    assert.deepEqual(
        second.out.map((line) => JSON.parse(line) as unknown),
        [{ command: "sessions:purge", deleted: 0 }],
    );
});

void test("R12: sessions:purge sale 1 con memoria como driver, con configuracion invalida o con la base inaccesible", async () => {
    const world = sessionWorld();
    const memory = harness(world);
    assert.equal(await runPurgeCli({ PERSISTENCE_DRIVER: "memory" }, memory.io, memory.deps), 1);
    assert.match(memory.err[0], /^sessions:purge: PERSISTENCE_DRIVER resolves to memory/);

    const invalid = harness(world);
    assert.equal(await runPurgeCli({ PERSISTENCE_DRIVER: "oracle" }, invalid.io, invalid.deps), 1);
    assert.equal(invalid.out.length, 0);

    const down = harness(world, { failOpen: true });
    assert.equal(await runPurgeCli(ENV, down.io, down.deps), 1);
    assert.match(down.err[0], /^sessions:purge: /);
    assert.deepEqual(down.out, []);
});
