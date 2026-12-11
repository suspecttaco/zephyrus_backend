import { test } from "node:test";
import assert from "node:assert/strict";
import { SessionRevoker } from "../src/application/session-revoker.js";
import { sessionWorld } from "./support/session-world.js";

const NOW = new Date("2026-03-03T09:00:00.000Z");

function revoker(overrides: { revoke?: (id: string, ttl: number) => Promise<void>; onAccess?: (id: string) => void }) {
    const repo = sessionWorld().repos.refreshSessionRepository;
    return new SessionRevoker(
        repo,
        { revoke: overrides.revoke ?? (() => Promise.resolve()) },
        5000,
        () => NOW,
        overrides.onAccess,
    );
}

void test("R9: blacklist vetaba solo los access que siguen vivos, con vida restante mas tolerancia", async () => {
    const calls: [string, number][] = [];
    const subject = revoker({
        revoke: (id, ttl) => {
            calls.push([id, ttl]);
            return Promise.resolve();
        },
    });
    await subject.blacklist([
        { tokenId: "alive", expiresAt: new Date(NOW.getTime() + 60_000) },
        { tokenId: "gone", expiresAt: new Date(NOW.getTime() - 1) },
        { tokenId: "edge", expiresAt: NOW },
    ]);
    assert.deepEqual(calls, [["alive", 65_000]]);
});

void test("R9: un fallo de la lista negra o del callback de tiempo real no se propaga ni impide el siguiente", async () => {
    const seen: string[] = [];
    const subject = revoker({
        revoke: (id) => (id === "a" ? Promise.reject(new Error("redis")) : Promise.resolve()),
        onAccess: (id) => {
            seen.push(id);
            if (id === "a") throw new Error("ws");
        },
    });
    await assert.doesNotReject(() =>
        subject.blacklist([
            { tokenId: "a", expiresAt: new Date(NOW.getTime() + 1000) },
            { tokenId: "b", expiresAt: new Date(NOW.getTime() + 1000) },
        ]),
    );
    assert.deepEqual(seen, ["a", "b"]);
});

void test("R9: revokeFamily de una familia inexistente no devuelve access que vetar", async () => {
    const subject = revoker({});
    assert.deepEqual(await subject.revokeFamily(crypto.randomUUID(), "logout"), []);
});
