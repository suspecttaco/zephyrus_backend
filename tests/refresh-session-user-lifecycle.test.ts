import { test } from "node:test";
import assert from "node:assert/strict";
import { UserRole } from "../src/domain/enums.js";
import { hashRefreshToken } from "../src/domain/refresh-token.js";
import { readJson } from "./helpers.js";
import { EMAIL, startRefreshApp, PASSWORD } from "./support/refresh-http.js";
import type { RefreshApp } from "./support/refresh-http.js";
import { sessionWorld } from "./support/session-world.js";

const LUIS = { email: "luis@example.com", name: "Luis" };

async function adminAndTarget(app: RefreshApp) {
    const admin = await app.signUp();
    const adminUser = await app.repos.userRepository.findByEmail(EMAIL);
    assert.ok(adminUser);
    await app.repos.userRepository.save(adminUser.withRole(UserRole.SYSTEM_ADMIN));
    const target = await app.signUp(LUIS);
    return { admin, target, targetId: (target.body.user as { id: string }).id };
}

function authorization(token: unknown): Record<string, string> {
    return { authorization: `Bearer ${String(token)}`, "content-type": "application/json" };
}

void test("R11: borrar un usuario elimina sus familias, su refresh deja de servir con 401 y su access ya no autentica", async () => {
    const app = await startRefreshApp();
    try {
        const { admin, target, targetId } = await adminAndTarget(app);
        const other = await app.signIn(LUIS);
        const removed = await fetch(`${app.baseURL}/api/v1/usuarios/${targetId}`, {
            method: "DELETE",
            headers: authorization(admin.body.accessToken),
        });
        assert.equal(removed.status, 204);
        assert.equal((await app.repos.userRepository.findById(targetId))?.isDeleted(), true);
        for (const token of [target.body.refreshToken, other.body.refreshToken]) {
            assert.equal(
                await app.repos.refreshSessionRepository.findByHashForUpdate(hashRefreshToken(token as string)),
                null,
            );
            assert.equal((await app.refresh({ refreshToken: token })).status, 401);
        }
        assert.equal((await app.me(target.body.accessToken as string)).status, 401);
    } finally {
        await app.close();
    }
});

void test("R11: borrar un usuario no toca las sesiones de los demas", async () => {
    const app = await startRefreshApp();
    try {
        const { admin, targetId } = await adminAndTarget(app);
        await fetch(`${app.baseURL}/api/v1/usuarios/${targetId}`, {
            method: "DELETE",
            headers: authorization(admin.body.accessToken),
        });
        assert.equal((await app.refresh({ refreshToken: admin.body.refreshToken })).status, 200);
    } finally {
        await app.close();
    }
});

void test("R11: cambiar el rol se ve tras renovar y cambiar el correo conserva la sesion", async () => {
    const app = await startRefreshApp();
    try {
        const { admin, target, targetId } = await adminAndTarget(app);
        const role = await fetch(`${app.baseURL}/api/v1/usuarios/${targetId}/rol`, {
            method: "PATCH",
            headers: authorization(admin.body.accessToken),
            body: JSON.stringify({ role: UserRole.READER }),
        });
        assert.equal(role.status, 200);
        const email = await fetch(`${app.baseURL}/api/v1/usuarios/${targetId}`, {
            method: "PATCH",
            headers: authorization(target.body.accessToken),
            body: JSON.stringify({ email: "nuevo-luis@example.com", currentPassword: PASSWORD }),
        });
        assert.equal(email.status, 200);
        const renewed = await readJson(await app.refresh({ refreshToken: target.body.refreshToken }));
        assert.equal((renewed.user as { role: string }).role, UserRole.READER);
        assert.equal((renewed.user as { email: string }).email, "nuevo-luis@example.com");
        assert.equal((await app.me(target.body.accessToken as string)).status, 200);
    } finally {
        await app.close();
    }
});

void test("R11: revokeAllForUser revoca todas las familias del usuario y veta el ultimo access de cada una", async () => {
    const world = sessionWorld();
    const user = await world.addUser();
    const stranger = await world.addUser();
    const phone = await world.issuer.issue(user);
    const laptop = await world.issuer.issue(user);
    const other = await world.issuer.issue(stranger);

    const refs = await world.revoker.revokeAllForUser(user.id, "admin");
    await world.revoker.blacklist(refs);

    assert.equal(refs.length, 2);
    for (const issued of [phone, laptop]) {
        const { tokenId } = await world.tokens.verify(issued.access.accessToken);
        assert.equal(await world.revocations.isRevoked(tokenId), true);
        const outcome = await world.refresh.execute({ refreshToken: issued.refreshToken, ip: "203.0.113.1" });
        assert.equal(outcome.kind === "denied" ? outcome.reason : outcome.kind, "revoked");
    }
    const strangerAccess = await world.tokens.verify(other.access.accessToken);
    assert.equal(await world.revocations.isRevoked(strangerAccess.tokenId), false);
    assert.equal((await world.refresh.execute({ refreshToken: other.refreshToken, ip: "203.0.113.1" })).kind, "ok");
});

void test("R11: revokeAllForUser en un usuario sin sesiones no devuelve nada y es idempotente", async () => {
    const world = sessionWorld();
    const user = await world.addUser();
    assert.deepEqual(await world.revoker.revokeAllForUser(user.id, "admin"), []);
    await world.issuer.issue(user);
    assert.equal((await world.revoker.revokeAllForUser(user.id, "user_deleted")).length, 1);
    assert.deepEqual(await world.revoker.revokeAllForUser(user.id, "user_deleted"), []);
});
