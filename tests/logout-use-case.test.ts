import { test } from "node:test";
import assert from "node:assert/strict";
import { Logout } from "../src/application/use-cases/logout.js";

const NOW = new Date("2026-12-01T10:00:00.000Z");

function build(graceMs: number) {
    const calls: { tokenId: string; ttlMs: number }[] = [];
    const logout = new Logout(
        {
            revoke: (tokenId, ttlMs) => {
                calls.push({ tokenId, ttlMs });
                return Promise.resolve();
            },
        },
        graceMs,
        () => NOW,
    );
    return { logout, calls };
}

void test("el TTL es la vida restante mas la tolerancia de reloj", async () => {
    const { logout, calls } = build(5000);
    await logout.execute({ tokenId: "a", expiresAt: new Date(NOW.getTime() + 60_000) });
    assert.deepEqual(calls, [{ tokenId: "a", ttlMs: 65_000 }]);
});

void test("un token expirado pero dentro de la tolerancia todavia se revoca por el resto de la tolerancia", async () => {
    const { logout, calls } = build(5000);
    await logout.execute({ tokenId: "a", expiresAt: new Date(NOW.getTime() - 4000) });
    assert.deepEqual(calls, [{ tokenId: "a", ttlMs: 1000 }]);
});

void test("en el borde exp + tolerancia no se escribe nada", async () => {
    const { logout, calls } = build(5000);
    await logout.execute({ tokenId: "a", expiresAt: new Date(NOW.getTime() - 5000) });
    await logout.execute({ tokenId: "b", expiresAt: new Date(NOW.getTime() - 60_000) });
    assert.deepEqual(calls, []);
});

void test("sin tolerancia el borde exp tampoco escribe", async () => {
    const { logout, calls } = build(0);
    await logout.execute({ tokenId: "a", expiresAt: NOW });
    await logout.execute({ tokenId: "b", expiresAt: new Date(NOW.getTime() + 1) });
    assert.deepEqual(calls, [{ tokenId: "b", ttlMs: 1 }]);
});
