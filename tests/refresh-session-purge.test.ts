import { test } from "node:test";
import assert from "node:assert/strict";
import { hashRefreshToken } from "../src/domain/refresh-token.js";
import { sessionWorld } from "./support/session-world.js";

async function exists(world: ReturnType<typeof sessionWorld>, token: string): Promise<boolean> {
    return (await world.repos.refreshSessionRepository.findByHashForUpdate(hashRefreshToken(token))) !== null;
}

void test("R12: la purga elimina lo vencido, deja las vigentes y es idempotente", async () => {
    const world = sessionWorld({ config: { maxSessionsPerUser: 50 } });
    const user = await world.addUser();
    const old = await world.issuer.issue(user);
    const consumed = await world.issuer.issue(user);
    await world.refresh.execute({ refreshToken: consumed.refreshToken, ip: "203.0.113.3" });
    world.clock.advanceDays(6);
    const fresh = await world.issuer.issue(user);
    world.clock.advanceDays(2);

    const first = await world.purge.execute();
    assert.equal(first.deleted, 3);
    assert.equal(await exists(world, old.refreshToken), false);
    assert.equal(await exists(world, consumed.refreshToken), false);
    assert.equal(await exists(world, fresh.refreshToken), true);
    assert.deepEqual(await world.purge.execute(), { deleted: 0 });
});

void test("R12: la purga trabaja por lotes acotados y se detiene en el tope de lotes", async () => {
    const world = sessionWorld({ config: { maxSessionsPerUser: 50 } });
    const user = await world.addUser();
    for (let index = 0; index < 7; index += 1) await world.issuer.issue(user);
    world.clock.advanceDays(8);
    assert.deepEqual(await world.purge.execute({ batch: 2, maxBatches: 2 }), { deleted: 4 });
    assert.deepEqual(await world.purge.execute({ batch: 2, maxBatches: 10 }), { deleted: 3 });
});

void test("R12: una fila que vence exactamente ahora se conserva y un milisegundo despues se elimina", async () => {
    const world = sessionWorld();
    const user = await world.addUser();
    const issued = await world.issuer.issue(user);
    world.clock.advanceDays(7);
    assert.deepEqual(await world.purge.execute(), { deleted: 0 });
    world.clock.set(new Date(world.clock.now().getTime() + 1));
    assert.deepEqual(await world.purge.execute(), { deleted: 1 });
    assert.equal(await exists(world, issued.refreshToken), false);
});

void test("R12: abrir una sesion purga como mucho 50 filas vencidas del propio usuario y ninguna de otro", async () => {
    const world = sessionWorld({ config: { maxSessionsPerUser: 50 } });
    const user = await world.addUser();
    const stranger = await world.addUser();
    const strangerOld = await world.issuer.issue(stranger);
    const mine: string[] = [];
    for (let index = 0; index < 60; index += 1) mine.push((await world.issuer.issue(user)).refreshToken);
    world.clock.advanceDays(8);
    await world.issuer.issue(user);
    let remaining = 0;
    for (const token of mine) if (await exists(world, token)) remaining += 1;
    assert.equal(remaining, 10);
    assert.equal(await exists(world, strangerOld.refreshToken), true);
});

void test("R12: renovar tambien purga hasta 50 filas vencidas del usuario", async () => {
    const world = sessionWorld({ config: { maxSessionsPerUser: 50, idleTtlMs: 3_600_000, absoluteTtlMs: 86_400_000 } });
    const user = await world.addUser();
    const old: string[] = [];
    for (let index = 0; index < 55; index += 1) old.push((await world.issuer.issue(user)).refreshToken);
    world.clock.advanceMinutes(30);
    const live = await world.issuer.issue(user);
    world.clock.advanceMinutes(40);
    assert.equal((await world.refresh.execute({ refreshToken: live.refreshToken, ip: "203.0.113.4" })).kind, "ok");
    let remaining = 0;
    for (const token of old) if (await exists(world, token)) remaining += 1;
    assert.equal(remaining, 5);
});
