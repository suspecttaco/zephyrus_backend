import { test } from "node:test";
import assert from "node:assert/strict";
import { inspect } from "node:util";
import { hashRefreshToken } from "../src/domain/refresh-token.js";
import { startRefreshApp, cookieValue, withCookie } from "./support/refresh-http.js";

function dump(value: unknown): string {
    return inspect(value, { depth: 12, maxArrayLength: null, maxStringLength: null, showHidden: false });
}

void test("R10: ningun almacen en memoria contiene el refresh token en claro, solo su SHA-256", async () => {
    const app = await startRefreshApp();
    try {
        const { response, body } = await app.signUp({ refreshTransport: "cookie" });
        const cookieToken = cookieValue(response) ?? "";
        const bodyLogin = await app.signIn();
        const rotated = await app.refresh(undefined, withCookie(cookieToken));
        const rotatedToken = cookieValue(rotated) ?? "";
        app.clock.advance(60);
        await app.refresh(undefined, withCookie(cookieToken));
        await app.revoke({ refreshToken: bodyLogin.body.refreshToken });

        const everything = dump(app.repos);
        const plain = [cookieToken, rotatedToken, bodyLogin.body.refreshToken as string, body.accessToken as string];
        for (const token of plain) assert.ok(!everything.includes(token), "el token aparece en claro");
        for (const token of plain.slice(0, 3)) {
            assert.ok(everything.includes(hashRefreshToken(token)), "falta el hash");
        }
    } finally {
        await app.close();
    }
});

void test("R10: la bitacora de seguridad y los eventos no llevan el token ni su hash tras un reuso", async () => {
    const app = await startRefreshApp();
    try {
        const { body } = await app.signUp();
        const token = body.refreshToken as string;
        await app.refresh({ refreshToken: token });
        app.clock.advance(60);
        assert.equal((await app.refresh({ refreshToken: token })).status, 401);
        const audit = dump(app.repos.auditLogRepository) + dump(app.repos.eventRepository);
        assert.ok(audit.includes("auth.refresh_reuse_detected"));
        assert.ok(!audit.includes(token));
        assert.ok(!audit.includes(hashRefreshToken(token)));
    } finally {
        await app.close();
    }
});

void test("R10: una consulta por el token en claro no encuentra la fila y la del hash si", async () => {
    const app = await startRefreshApp();
    try {
        const { body } = await app.signUp();
        const token = body.refreshToken as string;
        assert.equal(await app.repos.refreshSessionRepository.findByHashForUpdate(token), null);
        const stored = await app.repos.refreshSessionRepository.findByHashForUpdate(hashRefreshToken(token));
        assert.equal(stored?.tokenHash, hashRefreshToken(token));
        assert.ok(!dump(stored).includes(token));
    } finally {
        await app.close();
    }
});
