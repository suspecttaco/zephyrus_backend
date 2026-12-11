import { test } from "node:test";
import assert from "node:assert/strict";
import { hashRefreshToken } from "../src/domain/refresh-token.js";
import type { TokenRevocationStore } from "../src/application/token-revocation-store.js";
import { startRefreshApp } from "./support/refresh-http.js";
import { sessionWorld } from "./support/session-world.js";

const IP = "203.0.113.20";

function recording() {
    const calls: { tokenId: string; ttlMs: number }[] = [];
    return {
        calls,
        wrap: (inner: TokenRevocationStore): TokenRevocationStore => ({
            revoke: (tokenId, ttlMs) => {
                calls.push({ tokenId, ttlMs });
                return inner.revoke(tokenId, ttlMs);
            },
            isRevoked: (tokenId) => inner.isRevoked(tokenId),
        }),
    };
}

void test("R9: el access token de una familia revocada responde 401 en /auth/me y en otras rutas protegidas", async () => {
    const app = await startRefreshApp();
    try {
        const { body } = await app.signUp();
        assert.equal((await app.me(body.accessToken as string)).status, 200);
        assert.equal((await app.revoke({ refreshToken: body.refreshToken })).status, 204);
        assert.equal((await app.me(body.accessToken as string)).status, 401);
        const accounts = await fetch(`${app.baseURL}/api/v1/accounts`, {
            headers: { authorization: `Bearer ${String(body.accessToken)}` },
        });
        assert.equal(accounts.status, 401);
    } finally {
        await app.close();
    }
});

void test("R9: la rotacion deja valido el access anterior hasta su exp", async () => {
    const app = await startRefreshApp();
    try {
        const { body } = await app.signUp();
        app.clock.advance(120);
        assert.equal((await app.refresh({ refreshToken: body.refreshToken })).status, 200);
        assert.equal((await app.me(body.accessToken as string)).status, 200);
    } finally {
        await app.close();
    }
});

void test("R9: al revocar se veta el ultimo jti con TTL igual a la vida restante mas la tolerancia", async () => {
    const spy = recording();
    const world = sessionWorld({
        accessSeconds: 3600,
        revocations: spy.wrap,
    });
    const user = await world.addUser();
    const issued = await world.issuer.issue(user);
    world.clock.advanceMinutes(20);
    await world.revoke.execute({ refreshToken: issued.refreshToken });
    const { tokenId } = await world.tokens.verify(issued.access.accessToken);
    assert.deepEqual(spy.calls, [{ tokenId, ttlMs: 40 * 60_000 + 5000 }]);
    assert.equal(await world.revocations.isRevoked(tokenId), true);
    assert.deepEqual(world.disconnected, [tokenId]);
});

void test("R9: si el access ya expiro no se escribe en la lista negra", async () => {
    const spy = recording();
    const world = sessionWorld({ accessSeconds: 3600, revocations: spy.wrap });
    const user = await world.addUser();
    const issued = await world.issuer.issue(user);
    world.clock.advanceMinutes(61);
    await world.revoke.execute({ refreshToken: issued.refreshToken });
    assert.deepEqual(spy.calls, []);
    assert.deepEqual(world.disconnected, []);
});

void test("R9: con la lista negra caida la familia queda revocada en base de datos y no se puede renovar", async () => {
    const world = sessionWorld({
        revocations: () => ({
            revoke: () => Promise.reject(new Error("redis down")),
            isRevoked: () => Promise.resolve(false),
        }),
    });
    const user = await world.addUser();
    const issued = await world.issuer.issue(user);
    await assert.doesNotReject(() => world.revoke.execute({ refreshToken: issued.refreshToken }));
    const stored = await world.repos.refreshSessionRepository.findByHashForUpdate(
        hashRefreshToken(issued.refreshToken),
    );
    assert.equal(stored?.revokedReason, "logout");
    const outcome = await world.refresh.execute({ refreshToken: issued.refreshToken, ip: IP });
    assert.equal(outcome.kind === "denied" ? outcome.reason : outcome.kind, "revoked");
});

void test("R9: el reuso revoca el ultimo jti con el mismo calculo de TTL y avisa al canal de tiempo real", async () => {
    const spy = recording();
    const world = sessionWorld({ accessSeconds: 3600, revocations: spy.wrap });
    const user = await world.addUser();
    const first = await world.issuer.issue(user);
    const renewed = await world.refresh.execute({ refreshToken: first.refreshToken, ip: IP });
    assert.equal(renewed.kind, "ok");
    world.clock.advanceMinutes(10);
    await world.refresh.execute({ refreshToken: first.refreshToken, ip: IP });
    assert.equal(spy.calls.length, 1);
    assert.equal(spy.calls[0].ttlMs, 50 * 60_000 + 5000);
    assert.deepEqual(world.disconnected, [spy.calls[0].tokenId]);
});
