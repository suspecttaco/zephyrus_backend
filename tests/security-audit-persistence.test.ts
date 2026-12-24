import { test } from "node:test";
import assert from "node:assert/strict";
import { UserRole } from "../src/domain/enums.js";
import { startAuthTestApp } from "./support/auth-app-support.js";
import { withEntities } from "./support/entities-support.js";
import { allEntries, allEvents, assertReconciled } from "./support/audit-log.js";
import { allSecurity, makeSecurityEntry } from "./support/security-audit.js";

void test("R7: un 403 dentro de una operacion que revierte conserva la fila y el negocio queda revertido", async () => {
    await withEntities(
        async (app) => {
            const reader = await app.actor(UserRole.READER);
            const owner = await app.actor();
            const before = (await allEvents(app.repos.eventRepository)).length;
            const rejected = await app.call("POST", "/api/v1/accounts", owner, { name: "Cuenta", type: "DEBIT" });
            assert.equal(rejected.status, 500);
            assert.equal((await allEvents(app.repos.eventRepository)).length, before);
            assert.equal((await allEntries(app.repos.auditLogRepository)).length, 0);
            const denied = await app.call("POST", "/api/v1/gastos", reader, {});
            assert.equal(denied.status, 403);
            const rows = await allSecurity(app.repos.auditLogRepository);
            assert.deepEqual(
                rows.map(({ entry }) => entry.action),
                ["access.denied"],
            );
        },
        (repos) => {
            const failing = {
                append: () => Promise.reject(new Error("falla de auditoria de dominio")),
                eraseActor: () => Promise.resolve(),
                search: (query: Parameters<typeof repos.auditLogRepository.search>[0]) =>
                    repos.auditLogRepository.search(query),
            };
            return { auditLogRepository: failing };
        },
    );
});

void test("R7: un login fallido concurrente con una operacion de negocio que revierte conserva la fila", async () => {
    const app = await startAuthTestApp();
    try {
        await app.register({ email: "ana@example.com", password: "Clave1234", name: "Ana" });
        let release!: () => void;
        const gate = new Promise<void>((resolve) => {
            release = resolve;
        });
        const rolledBack = app.repos.unitOfWork
            .run(async () => {
                await app.repos.auditLogRepository.append((await import("./support/audit-log.js")).makeAuditEntry());
                await gate;
                throw new Error("revierte");
            })
            .catch((error: unknown) => error);
        const reply = await app.login({ email: "ana@example.com", password: "Incorrecta99" });
        assert.equal(reply.status, 401);
        release();
        assert.ok((await rolledBack) instanceof Error);
        const rows = await allSecurity(app.repos.auditLogRepository);
        assert.ok(rows.some(({ entry }) => entry.action === "auth.login_failed"));
        assert.equal((await allEntries(app.repos.auditLogRepository)).length, 0);
    } finally {
        await app.close();
    }
});

void test("R7/R8: registrar entradas de seguridad no crea eventos ni entradas de dominio y /eventos no las muestra", async () => {
    await withEntities(async (app) => {
        const admin = await app.actor(UserRole.HOUSEHOLD_ADMIN);
        for (let i = 0; i < 3; i += 1) await app.repos.securityAuditRepository.append(makeSecurityEntry());
        assert.equal((await allEvents(app.repos.eventRepository)).length, 0);
        assert.equal((await allEntries(app.repos.auditLogRepository)).length, 0);
        const reply = await app.call("GET", "/api/v1/eventos", admin);
        assert.equal(reply.status, 200);
        assert.equal(reply.body.total, 0);
        assert.doesNotMatch(JSON.stringify(reply.body), /auth\.|access\.|security\./);
    });
});

void test("R8: la reconciliacion evento == entrada de dominio sigue exacta tras mezclar negocio, logins fallidos y 403", async () => {
    await withEntities(async (app) => {
        const reader = await app.actor(UserRole.READER);
        const owner = await app.actor();
        for (let i = 0; i < 3; i += 1) {
            const created = await app.call("POST", "/api/v1/accounts", owner, {
                name: `Cuenta ${String(i)}`,
                type: "DEBIT",
            });
            assert.equal(created.status, 201);
            await app.call("POST", "/api/v1/auth/login", undefined, {
                email: "nadie@example.com",
                password: "Incorrecta99",
            });
            assert.equal((await app.call("POST", "/api/v1/gastos", reader, {})).status, 403);
        }
        const count = await assertReconciled(app.repos, "mezcla");
        assert.equal(count, 3);
        const rows = await allSecurity(app.repos.auditLogRepository);
        assert.equal(rows.filter(({ entry }) => entry.action === "auth.login_failed").length, 3);
        assert.equal(rows.filter(({ entry }) => entry.action === "access.denied").length, 3);
    });
});
