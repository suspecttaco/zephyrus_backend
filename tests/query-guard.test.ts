import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Request, Response } from "express";
import { UserRole } from "../src/domain/enums.js";
import { RequestValidationError } from "../src/presentation/http.js";
import { rejectUnknownQuery } from "../src/presentation/query-guard.js";
import { startRbacApp } from "./support/rbac-support.js";
import type { RbacApp } from "./support/rbac-support.js";

function run(query: unknown): unknown[] {
    const calls: unknown[] = [];
    rejectUnknownQuery({ query } as Request, {} as Response, (error?: unknown) => calls.push(error));
    return calls;
}

void test("la guarda deja pasar una consulta vacía", () => {
    assert.deepEqual(run({}), [undefined]);
});

void test("la guarda rechaza un parámetro desconocido con el nombre del campo", () => {
    const [error] = run({ zzExtra: "1" });
    assert.ok(error instanceof RequestValidationError);
    assert.equal(error.asBadRequest, true);
    assert.deepEqual(error.details, [{ field: "zzExtra", message: "Unknown field." }]);
});

void test("la guarda rechaza parámetros repetidos y anidados sin lanzar", () => {
    for (const query of [{ page: ["1", "2"] }, { page: { a: "1" } }]) {
        const [error] = run(query);
        assert.ok(error instanceof RequestValidationError, JSON.stringify(query));
        assert.equal(error.details[0]?.message, "Unknown field.");
    }
});

let app: RbacApp;
before(async () => {
    app = await startRbacApp();
});
after(async () => {
    await app.close();
});

void test("un anónimo recibe 401 y no 400 aunque la consulta sea inválida", async () => {
    const response = await app.send("GET", `/api/v1/grupohogares/${randomUUID()}?zzExtra=1`);
    assert.equal(response.status, 401);
});

void test("un rol sin permiso recibe 403 y no 400 aunque la consulta sea inválida", async () => {
    const reader = await app.addUser(UserRole.MEMBER, "reader@example.com");
    const token = await app.tokenOf(reader);
    const response = await app.send("DELETE", `/api/v1/usuarios/${randomUUID()}?zzExtra=1`, { token });
    assert.equal(response.status, 403);
});

void test("una consulta desconocida autenticada recibe 400 y la repetida o anidada también", async () => {
    const admin = await app.addUser(UserRole.HOUSEHOLD_ADMIN, "admin@example.com");
    const token = await app.tokenOf(admin);
    for (const query of ["zzExtra=1", "a=1&a=2", "a[b]=1"]) {
        const response = await app.send("GET", `/api/v1/auth/me?${query}`, { token });
        assert.equal(response.status, 400, query);
        const body = (await response.json()) as { error: { code: string } };
        assert.equal(body.error.code, "invalid_request");
    }
    assert.equal((await app.send("GET", "/api/v1/auth/me", { token })).status, 200);
});
