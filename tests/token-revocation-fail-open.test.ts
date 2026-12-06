import { test } from "node:test";
import assert from "node:assert/strict";
import { MemoryTokenRevocationStore } from "../src/application/memory-token-revocation-store.js";
import type { TokenRevocationStore } from "../src/application/token-revocation-store.js";
import { FailOpenTokenRevocationStore } from "../src/infrastructure/security/fail-open-token-revocation-store.js";
import { manualClock } from "./support/login-throttle-support.js";

const TOKEN_ID = "6f1c0a52-3b9e-4d0c-9a52-0d8a3f6b7e11";
const SUBJECT = "0b1d4c9e-7e2a-4f30-8a66-2a5d9f3c1b77";

class ScriptedPrimary implements TokenRevocationStore {
    up = true;
    failure: Error | undefined;
    readonly revoked = new Map<string, number>();
    checks = 0;

    revoke(tokenId: string, ttlMs: number): Promise<void> {
        if (this.failure) return Promise.reject(this.failure);
        this.revoked.set(tokenId, ttlMs);
        return Promise.resolve();
    }

    isRevoked(tokenId: string): Promise<boolean> {
        this.checks += 1;
        if (this.failure) return Promise.reject(this.failure);
        return Promise.resolve(this.revoked.has(tokenId));
    }
}

function build() {
    const clock = manualClock();
    const primary = new ScriptedPrimary();
    const local = new MemoryTokenRevocationStore(clock.now);
    const lines: string[] = [];
    const store = new FailOpenTokenRevocationStore({
        primary,
        local,
        isPrimaryUp: () => primary.up,
        warn: (line) => lines.push(line),
        now: () => new Date("2026-12-01T10:00:00.000Z"),
    });
    return { primary, local, store, lines, clock };
}

function parsed(lines: string[]): Record<string, unknown>[] {
    return lines.map((line) => JSON.parse(line) as Record<string, unknown>);
}

void test("con el primario sano delega y no escribe en el respaldo ni en el log", async () => {
    const { primary, local, store, lines } = build();
    await store.revoke(TOKEN_ID, 5000);
    assert.equal(primary.revoked.get(TOKEN_ID), 5000);
    assert.equal(local.size, 0);
    assert.equal(await store.isRevoked(TOKEN_ID), true);
    assert.equal(await store.isRevoked("otro"), false);
    assert.deepEqual(lines, []);
});

void test("primario caido: isRevoked devuelve false sin consultarlo y avisa una sola vez por episodio", async () => {
    const { primary, store, lines } = build();
    primary.up = false;
    for (let i = 0; i < 5; i += 1) assert.equal(await store.isRevoked(TOKEN_ID), false);
    assert.equal(primary.checks, 0);
    assert.deepEqual(parsed(lines), [
        {
            at: "2026-12-01T10:00:00.000Z",
            level: "warn",
            event: "token_revocation_unavailable",
            operation: "check",
            reason: "down",
        },
    ]);
});

void test("errores del primario: fail-open con el motivo corto y un aviso por episodio", async () => {
    const cases: [string, string][] = [
        ["redis eval timed out", "timeout"],
        ["redis not ready", "down"],
        ["unexpected redis reply", "error"],
        ["ECONNRESET 10.0.0.5:6379 password=hunter2", "error"],
    ];
    for (const [message, reason] of cases) {
        const { primary, store, lines } = build();
        primary.failure = new Error(message);
        assert.equal(await store.isRevoked(TOKEN_ID), false);
        assert.equal(await store.isRevoked(TOKEN_ID), false);
        const entries = parsed(lines);
        assert.equal(entries.length, 1, message);
        assert.equal(entries[0].reason, reason, message);
        assert.ok(!lines[0].includes("10.0.0.5") && !lines[0].includes("hunter2"));
    }
});

void test("al volver el primario se emite token_revocation_recovered una vez y un nuevo episodio avisa de nuevo", async () => {
    const { primary, store, lines } = build();
    primary.up = false;
    await store.isRevoked(TOKEN_ID);
    primary.up = true;
    await store.isRevoked(TOKEN_ID);
    await store.isRevoked(TOKEN_ID);
    assert.deepEqual(
        parsed(lines).map((entry) => entry.event),
        ["token_revocation_unavailable", "token_revocation_recovered"],
    );
    primary.up = false;
    await store.isRevoked(TOKEN_ID);
    assert.equal(lines.length, 3);
});

void test("revoke con el primario caido nunca rechaza, avisa en cada fallo y guarda en el respaldo", async () => {
    const { primary, local, store, lines } = build();
    primary.up = false;
    await store.revoke(TOKEN_ID, 5000);
    await store.revoke("otro", 5000);
    primary.up = true;
    primary.failure = new Error("redis eval timed out");
    await store.revoke("tercero", 5000);
    const entries = parsed(lines);
    assert.deepEqual(
        entries.map((entry) => [entry.event, entry.operation, entry.reason]),
        [
            ["token_revocation_unavailable", "revoke", "down"],
            ["token_revocation_unavailable", "revoke", "down"],
            ["token_revocation_unavailable", "revoke", "timeout"],
        ],
    );
    assert.equal(local.size, 3);
});

void test("la revocacion hecha durante la caida sigue vigente tras recuperar el primario", async () => {
    const { primary, store, lines } = build();
    primary.up = false;
    await store.revoke(TOKEN_ID, 5000);
    primary.up = true;
    assert.equal(await store.isRevoked(TOKEN_ID), true);
    assert.equal(await store.isRevoked("otro"), false);
    assert.deepEqual(
        parsed(lines).map((entry) => entry.event),
        ["token_revocation_unavailable", "token_revocation_recovered"],
    );
});

void test("el respaldo local gana sobre un primario que responde no revocado", async () => {
    const { primary, local, store } = build();
    await local.revoke(TOKEN_ID, 5000);
    assert.equal(primary.revoked.has(TOKEN_ID), false);
    assert.equal(await store.isRevoked(TOKEN_ID), true);
    assert.equal(primary.checks, 0);
});

void test("el log no contiene token, jti, sub ni mensajes de error", async () => {
    const { primary, store, lines } = build();
    primary.failure = new Error(`fallo con ${TOKEN_ID} y ${SUBJECT}`);
    await store.isRevoked(TOKEN_ID);
    await store.revoke(TOKEN_ID, 5000);
    assert.equal(lines.length, 2);
    for (const line of lines) {
        assert.ok(!line.includes(TOKEN_ID) && !line.includes(SUBJECT));
        assert.deepEqual(
            Object.keys(JSON.parse(line) as object).sort(),
            ["at", "event", "level", "operation", "reason"].sort(),
        );
    }
});

void test("sin warn inyectado usa console.warn", async () => {
    const original = console.warn;
    const seen: string[] = [];
    console.warn = (line: string) => {
        seen.push(line);
    };
    try {
        const store = new FailOpenTokenRevocationStore({
            primary: new ScriptedPrimary(),
            local: new MemoryTokenRevocationStore(),
            isPrimaryUp: () => false,
        });
        await store.isRevoked(TOKEN_ID);
    } finally {
        console.warn = original;
    }
    assert.equal(seen.length, 1);
    assert.equal((JSON.parse(seen[0]) as { event: string }).event, "token_revocation_unavailable");
});
