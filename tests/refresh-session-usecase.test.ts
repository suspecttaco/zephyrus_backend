import { test } from "node:test";
import assert from "node:assert/strict";
import { UserRole } from "../src/domain/enums.js";
import { TooManyAttemptsError } from "../src/domain/errors.js";
import { hashRefreshToken } from "../src/domain/refresh-token.js";
import type { RefreshOutcome } from "../src/application/use-cases/auth/refresh-session.js";
import { DAY_MS, SECOND_MS } from "./support/session-clock.js";
import { sessionWorld } from "./support/session-world.js";

const IP = "203.0.113.7";

function okOf(outcome: RefreshOutcome) {
    if (outcome.kind !== "ok") throw new Error(`expected ok, got ${outcome.kind}`);
    return outcome;
}

void test("R2: renovar consume el token, emite uno nuevo de la misma familia y un access nuevo", async () => {
    const world = sessionWorld();
    const user = await world.addUser();
    const first = await world.issuer.issue(user);
    world.clock.advanceMinutes(55);

    const outcome = okOf(await world.refresh.execute({ refreshToken: first.refreshToken, ip: IP }));

    assert.notEqual(outcome.session.refreshToken, first.refreshToken);
    assert.notEqual(outcome.session.access.accessToken, first.access.accessToken);
    assert.equal(outcome.user.id, user.id);
    const parent = await world.rowOf(first.refreshToken);
    const child = await world.rowOf(outcome.session.refreshToken);
    assert.equal(parent.usedAt?.getTime(), world.clock.now().getTime());
    assert.equal(child.parentId, parent.id);
    assert.equal(child.familyId, parent.familyId);
    assert.equal(child.accessTokenId, (await world.tokens.verify(outcome.session.access.accessToken)).tokenId);
});

void test("R2: el rol se lee de la base al renovar", async () => {
    const world = sessionWorld();
    const user = await world.addUser();
    const first = await world.issuer.issue(user);
    await world.repos.userRepository.save(user.withRole(UserRole.HOUSEHOLD_ADMIN));
    const outcome = okOf(await world.refresh.execute({ refreshToken: first.refreshToken, ip: IP }));
    assert.equal(outcome.user.role, UserRole.HOUSEHOLD_ADMIN);
});

void test("R2: un usuario inexistente se deniega como desconocido y cuenta como fallo", async () => {
    const world = sessionWorld({ rateLimit: { maxAttempts: 1 } });
    const user = await world.addUser();
    const first = await world.issuer.issue(user);
    await world.repos.userRepository.delete(user.id);
    const outcome = await world.refresh.execute({ refreshToken: first.refreshToken, ip: IP });
    assert.deepEqual(outcome, { kind: "denied", reason: "unknown", ownerId: user.id });
    await assert.rejects(
        () => world.refresh.execute({ refreshToken: first.refreshToken, ip: IP }),
        TooManyAttemptsError,
    );
});

void test("R4: un token inexistente se deniega sin dueno", async () => {
    const world = sessionWorld();
    const outcome = await world.refresh.execute({ refreshToken: "z".repeat(43), ip: IP });
    assert.deepEqual(outcome, { kind: "denied", reason: "unknown", ownerId: null });
});

void test("R4: sin uso durante mas de 7 dias el token esta vencido y no emite nada", async () => {
    const world = sessionWorld();
    const user = await world.addUser();
    const first = await world.issuer.issue(user);
    world.clock.advanceDays(8);
    const outcome = await world.refresh.execute({ refreshToken: first.refreshToken, ip: IP });
    assert.deepEqual(outcome, { kind: "denied", reason: "expired", ownerId: user.id });
    assert.equal(
        (await world.repos.refreshSessionRepository.findByHashForUpdate(hashRefreshToken(first.refreshToken)))?.usedAt,
        null,
    );
});

void test("R4: un token vencido por inactividad no mata la familia al presentarlo despues de rotarlo", async () => {
    const world = sessionWorld();
    const user = await world.addUser();
    const first = await world.issuer.issue(user);
    world.clock.advanceDays(6);
    const second = okOf(await world.refresh.execute({ refreshToken: first.refreshToken, ip: IP }));
    world.clock.advanceDays(2);
    const stale = await world.refresh.execute({ refreshToken: first.refreshToken, ip: IP });
    assert.equal(stale.kind, "denied");
    const live = await world.refresh.execute({ refreshToken: second.session.refreshToken, ip: IP });
    assert.equal(live.kind, "ok");
});

void test("R5: presentar un token consumido fuera de la gracia revoca la familia y el ultimo access", async () => {
    const world = sessionWorld();
    const user = await world.addUser();
    const first = await world.issuer.issue(user);
    world.clock.advanceMinutes(55);
    const second = okOf(await world.refresh.execute({ refreshToken: first.refreshToken, ip: IP }));
    const secondJti = (await world.tokens.verify(second.session.access.accessToken)).tokenId;
    world.clock.advanceMinutes(1);

    const outcome = await world.refresh.execute({ refreshToken: first.refreshToken, ip: IP });

    assert.deepEqual(outcome, { kind: "denied", reason: "reuse", ownerId: user.id });
    assert.equal(await world.revocations.isRevoked(secondJti), true);
    assert.deepEqual(world.disconnected, [secondJti]);
    const legit = await world.refresh.execute({ refreshToken: second.session.refreshToken, ip: IP });
    assert.deepEqual(legit, { kind: "denied", reason: "revoked", ownerId: user.id });
    const family = await world.repos.refreshSessionRepository.latestOfFamily(
        (await world.rowOf(first.refreshToken)).familyId,
    );
    assert.equal(family?.revokedReason, "reuse");
});

void test("R6: dentro de la gracia la segunda presentacion es conflicto, sin revocar ni contar fallo", async () => {
    const world = sessionWorld({ rateLimit: { maxAttempts: 1 } });
    const user = await world.addUser();
    const first = await world.issuer.issue(user);
    const second = okOf(await world.refresh.execute({ refreshToken: first.refreshToken, ip: IP }));
    world.clock.advanceSeconds(3);

    for (let attempt = 0; attempt < 3; attempt += 1) {
        assert.deepEqual(await world.refresh.execute({ refreshToken: first.refreshToken, ip: IP }), {
            kind: "conflict",
        });
    }
    assert.deepEqual(world.disconnected, []);
    assert.equal((await world.refresh.execute({ refreshToken: second.session.refreshToken, ip: IP })).kind, "ok");
});

void test("R6: el limite exacto de la gracia aun es conflicto y un milisegundo despues es reuso", async () => {
    const world = sessionWorld({ config: { reuseGraceMs: 10 * SECOND_MS } });
    const user = await world.addUser();
    const first = await world.issuer.issue(user);
    okOf(await world.refresh.execute({ refreshToken: first.refreshToken, ip: IP }));
    world.clock.advanceSeconds(10);
    assert.equal((await world.refresh.execute({ refreshToken: first.refreshToken, ip: IP })).kind, "conflict");
    world.clock.set(new Date(world.clock.now().getTime() + 1));
    const late = await world.refresh.execute({ refreshToken: first.refreshToken, ip: IP });
    assert.equal(late.kind === "denied" ? late.reason : late.kind, "reuse");
});

void test("R4: tope absoluto, usando el token cada 6 dias la familia muere al dia 30", async () => {
    const world = sessionWorld();
    const user = await world.addUser();
    let token = (await world.issuer.issue(user)).refreshToken;
    for (let day = 6; day <= 24; day += 6) {
        world.clock.advanceDays(6);
        token = okOf(await world.refresh.execute({ refreshToken: token, ip: IP })).session.refreshToken;
    }
    world.clock.advanceDays(5);
    const last = okOf(await world.refresh.execute({ refreshToken: token, ip: IP }));
    assert.equal(last.session.refreshExpiresIn, 1 * (DAY_MS / 1000) - 0);
    world.clock.advanceDays(1);
    const dead = await world.refresh.execute({ refreshToken: last.session.refreshToken, ip: IP });
    assert.equal(dead.kind === "denied" ? dead.reason : dead.kind, "expired");
});

void test("R8: superado el limite, hasta un token valido recibe 429 y el correcto no reinicia el contador", async () => {
    const world = sessionWorld({ rateLimit: { maxAttempts: 2, windowSeconds: 900 } });
    const user = await world.addUser();
    const first = await world.issuer.issue(user);
    await world.refresh.execute({ refreshToken: "a".repeat(43), ip: IP });
    const ok = okOf(await world.refresh.execute({ refreshToken: first.refreshToken, ip: IP }));
    await world.refresh.execute({ refreshToken: "b".repeat(43), ip: IP });
    await assert.rejects(
        () => world.refresh.execute({ refreshToken: ok.session.refreshToken, ip: IP }),
        (error: unknown) => error instanceof TooManyAttemptsError && error.retryAfterSeconds > 0,
    );
    assert.equal(
        (await world.refresh.execute({ refreshToken: ok.session.refreshToken, ip: "198.51.100.9" })).kind,
        "ok",
    );
    world.clock.advanceSeconds(901);
    assert.equal((await world.refresh.execute({ refreshToken: "c".repeat(43), ip: IP })).kind, "denied");
});

void test("R12: renovar purga como mucho 50 filas vencidas del propio usuario", async () => {
    const world = sessionWorld();
    const user = await world.addUser();
    const stranger = await world.addUser();
    await world.issuer.issue(stranger);
    for (let index = 0; index < 60; index += 1) await world.issuer.issue(user);
    const live = await world.issuer.issue(user);
    world.clock.advanceDays(8);
    await world.issuer.issue(stranger);
    const survivor = await world.repos.refreshSessionRepository.findByHashForUpdate(
        hashRefreshToken(live.refreshToken),
    );
    assert.ok(survivor);
    assert.equal(survivor.isExpired(world.clock.now()), true);
});
