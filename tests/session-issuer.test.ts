import { test } from "node:test";
import assert from "node:assert/strict";
import { hashRefreshToken } from "../src/domain/refresh-token.js";
import { sessionWorld } from "./support/session-world.js";

void test("R15: abrir la sesion 11 revoca con evicted la familia mas antigua y veta su ultimo access", async () => {
    const world = sessionWorld({ config: { maxSessionsPerUser: 10 } });
    const user = await world.addUser();
    const issued = [];
    for (let index = 0; index < 11; index += 1) {
        issued.push(await world.issuer.issue(user));
        world.clock.advanceSeconds(1);
    }
    const oldest = await world.repos.refreshSessionRepository.findByHashForUpdate(
        hashRefreshToken(issued[0].refreshToken),
    );
    assert.equal(oldest?.revokedReason, "evicted");
    const { tokenId } = await world.tokens.verify(issued[0].access.accessToken);
    assert.equal(await world.revocations.isRevoked(tokenId), true);
    for (const survivor of issued.slice(1)) {
        const row = await world.repos.refreshSessionRepository.findByHashForUpdate(
            hashRefreshToken(survivor.refreshToken),
        );
        assert.equal(row?.revokedAt, null);
    }
    const active = await world.repos.refreshSessionRepository.activeFamilies(user.id, world.clock.now());
    assert.equal(active.length, 10);
});

void test("R15: con el tope en 1 cada sesion nueva expulsa a la anterior y las otras personas no se ven afectadas", async () => {
    const world = sessionWorld({ config: { maxSessionsPerUser: 1 } });
    const user = await world.addUser();
    const stranger = await world.addUser();
    const strangerSession = await world.issuer.issue(stranger);
    const first = await world.issuer.issue(user);
    world.clock.advanceSeconds(1);
    const second = await world.issuer.issue(user);
    const outcome = await world.refresh.execute({ refreshToken: first.refreshToken, ip: "203.0.113.2" });
    assert.equal(outcome.kind === "denied" ? outcome.reason : outcome.kind, "revoked");
    assert.equal((await world.refresh.execute({ refreshToken: second.refreshToken, ip: "203.0.113.2" })).kind, "ok");
    assert.equal(
        (await world.refresh.execute({ refreshToken: strangerSession.refreshToken, ip: "203.0.113.2" })).kind,
        "ok",
    );
});

void test("R15: una familia vencida o revocada no cuenta para el tope", async () => {
    const world = sessionWorld({ config: { maxSessionsPerUser: 2 } });
    const user = await world.addUser();
    const old = await world.issuer.issue(user);
    world.clock.advanceDays(8);
    const second = await world.issuer.issue(user);
    world.clock.advanceSeconds(1);
    const third = await world.issuer.issue(user);
    const oldRow = await world.repos.refreshSessionRepository.findByHashForUpdate(hashRefreshToken(old.refreshToken));
    assert.equal(oldRow, null, "la purga oportunista retiro la fila vencida");
    for (const survivor of [second, third]) {
        const row = await world.repos.refreshSessionRepository.findByHashForUpdate(
            hashRefreshToken(survivor.refreshToken),
        );
        assert.equal(row?.revokedAt, null);
    }
    world.clock.advanceSeconds(1);
    await world.issuer.issue(user);
    const evicted = await world.repos.refreshSessionRepository.findByHashForUpdate(
        hashRefreshToken(second.refreshToken),
    );
    assert.equal(evicted?.revokedReason, "evicted");
});

void test("R1: issue devuelve refreshExpiresIn segun el vencimiento efectivo y un token que cumple el patron", async () => {
    const world = sessionWorld({ config: { idleTtlMs: 3_600_000, absoluteTtlMs: 7_200_000 } });
    const user = await world.addUser();
    const issued = await world.issuer.issue(user);
    assert.equal(issued.refreshExpiresIn, 3600);
    assert.match(issued.refreshToken, /^[A-Za-z0-9_-]{43}$/);
    assert.equal(issued.access.expiresIn, 3600);
});
