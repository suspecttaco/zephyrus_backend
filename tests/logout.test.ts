import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { MemoryTokenRevocationStore } from "../src/application/memory-token-revocation-store.js";
import { startAuthTestApp } from "./support/auth-app-support.js";
import type { AuthTestApp } from "./support/auth-app-support.js";
import {
    TEST_SECRET,
    VALID_HEADER,
    tokenIdOf,
    captureConsole,
    forgeToken,
    validClaims,
} from "./support/auth-support.js";
import { readJson } from "./helpers.js";

const LOGOUT = "/api/v1/auth/logout";
const PASSWORD = "Clave1234";

class SpyRevocations extends MemoryTokenRevocationStore {
    readonly revoked: string[] = [];
    readonly checked: string[] = [];

    override revoke(tokenId: string, ttlMs: number): Promise<void> {
        this.revoked.push(tokenId);
        return super.revoke(tokenId, ttlMs);
    }

    override isRevoked(tokenId: string): Promise<boolean> {
        this.checked.push(tokenId);
        return super.isRevoked(tokenId);
    }
}

async function withApp(
    body: (app: AuthTestApp, revocations: SpyRevocations) => Promise<void>,
    options: { jwtClockToleranceSeconds?: number } = {},
): Promise<void> {
    const revocations = new SpyRevocations();
    const app = await startAuthTestApp({ tokenRevocations: revocations, ...options });
    try {
        await body(app, revocations);
    } finally {
        await app.close();
    }
}

async function signUp(app: AuthTestApp, email = "ana@example.com"): Promise<{ token: string; userId: string }> {
    const response = await app.register({ email, password: PASSWORD, name: "Ana" });
    assert.equal(response.status, 201);
    const body = await readJson(response);
    return { token: body.accessToken as string, userId: (body.user as { id: string }).id };
}

async function loginToken(app: AuthTestApp, email = "ana@example.com"): Promise<string> {
    const response = await app.login({ email, password: PASSWORD });
    assert.equal(response.status, 200);
    return (await readJson(response)).accessToken as string;
}

interface Fingerprint {
    status: number;
    text: string;
    www: string | null;
}

async function snapshot(response: Response): Promise<Fingerprint> {
    return { status: response.status, text: await response.text(), www: response.headers.get("www-authenticate") };
}

void test("logout responde 204 sin cuerpo y no-store, y el token deja de abrir me", async () => {
    await withApp(async (app) => {
        const { token } = await signUp(app);
        assert.equal((await app.me(token)).status, 200);
        const response = await app.logout(token);
        assert.equal(response.status, 204);
        assert.equal(response.headers.get("cache-control"), "no-store");
        assert.equal(await response.text(), "");
        assert.equal(response.headers.get("content-type"), null);
        assert.equal(response.headers.get("set-cookie"), null);
        const after = await app.me(token);
        assert.equal(after.status, 401);
        assert.equal(after.headers.get("www-authenticate"), "Bearer");
        assert.deepEqual(await readJson(after), await readJson(await app.me("no-es-un-token.a.b")));
    });
});

void test("el 401 del token revocado es identico al de un token inventado", async () => {
    await withApp(async (app) => {
        const { token } = await signUp(app);
        await app.logout(token);
        const revoked = await snapshot(await app.me(token));
        const tampered = await snapshot(await app.me(`${token.slice(0, -4)}AAAA`));
        assert.deepEqual(revoked, tampered);
        assert.ok(!/revoc|revoked/i.test(revoked.text));
    });
});

void test("un token revocado da 401 tambien en el resto de rutas protegidas", async () => {
    await withApp(async (app) => {
        const { token } = await signUp(app);
        await app.logout(token);
        for (const path of ["/api/v1/grupos", "/api/v1/usuarios", "/api/v1/notificaciones", "/api/v1/auth/me"]) {
            const response = await fetch(`${app.baseURL}${path}`, { headers: { authorization: `Bearer ${token}` } });
            assert.equal(response.status, 401, path);
        }
    });
});

void test("repetir el logout con el token revocado da 204 cada vez y no duplica la revocacion vigente", async () => {
    await withApp(async (app, revocations) => {
        const { token } = await signUp(app);
        for (let i = 0; i < 3; i += 1) assert.equal((await app.logout(token)).status, 204);
        assert.equal(revocations.size, 1);
    });
});

void test("dos logouts simultaneos del mismo token dan 204 y 204", async () => {
    await withApp(async (app, revocations) => {
        const { token } = await signUp(app);
        const responses = await Promise.all([app.logout(token), app.logout(token)]);
        assert.deepEqual(
            responses.map((response) => response.status),
            [204, 204],
        );
        assert.equal(revocations.size, 1);
        assert.equal((await app.me(token)).status, 401);
    });
});

void test("el logout solo revoca el token presentado: otro token del mismo usuario sigue valido", async () => {
    await withApp(async (app) => {
        const { token: first } = await signUp(app);
        const second = await loginToken(app);
        assert.notEqual(first, second);
        assert.equal((await app.logout(first)).status, 204);
        assert.equal((await app.me(first)).status, 401);
        assert.equal((await app.me(second)).status, 200);
    });
});

void test("el logout de un usuario no afecta al token de otro", async () => {
    await withApp(async (app) => {
        const ana = await signUp(app);
        const luis = await signUp(app, "luis@example.com");
        await app.logout(ana.token);
        assert.equal((await app.me(luis.token)).status, 200);
    });
});

void test("login y registro posteriores al logout siguen emitiendo sesiones validas", async () => {
    await withApp(async (app) => {
        const { token } = await signUp(app);
        await app.logout(token);
        const fresh = await loginToken(app);
        assert.equal((await app.me(fresh)).status, 200);
    });
});

void test("la revocacion escribe solo el jti del token verificado", async () => {
    await withApp(async (app, revocations) => {
        const { token } = await signUp(app);
        const jti = tokenIdOf(token);
        await app.logout(token);
        assert.deepEqual(revocations.revoked, [jti]);
    });
});

void test("la revocacion expira junto con el token mas la tolerancia", async () => {
    await withApp(async (app) => {
        const { token } = await signUp(app);
        await app.logout(token);
        assert.equal((await app.me(token)).status, 401);
        app.clock.advance(900 + 5 + 1);
        assert.equal((await app.me(token)).status, 401);
    });
});

void test("un token invalido da el mismo 401 en me y en logout y no toca la lista negra", async () => {
    await withApp(async (app, revocations) => {
        const { userId, token } = await signUp(app);
        const [header, payload, signature] = token.split(".");
        const claims = validClaims(app.clock, { sub: userId });
        const invalid: [string, string][] = [
            [
                "payload modificado con la firma original",
                `${header}.${Buffer.from(JSON.stringify({ ...claims })).toString("base64url")}.${signature}`,
            ],
            ["firma recortada", `${header}.${payload}.${signature.slice(0, -6)}`],
            ["firma de otro secreto", forgeToken(VALID_HEADER, claims, "other-secret-0123456789-abcdefghijklmnopq")],
            [
                "firma no canonica",
                `${header}.${payload}.${signature.slice(0, -1)}${signature.endsWith("A") ? "B" : "A"}`,
            ],
            [
                "expirado fuera de la tolerancia",
                forgeToken(VALID_HEADER, { ...claims, iat: app.clock.seconds() - 906, exp: app.clock.seconds() - 6 }),
            ],
            ["alg none sin firma y con jti real", forgeToken({ alg: "none", typ: "at+jwt" }, claims, null)],
            ["alg none con firma", forgeToken({ alg: "none", typ: "at+jwt" }, claims, TEST_SECRET)],
            ["HS384", forgeToken({ alg: "HS384", typ: "at+jwt" }, claims, TEST_SECRET, "sha384")],
            ["RS256", forgeToken({ alg: "RS256", typ: "at+jwt" }, claims, TEST_SECRET)],
            ["typ distinto", forgeToken({ alg: "HS256", typ: "JWT" }, claims, TEST_SECRET)],
        ];
        const reference = await snapshot(await app.me("sin.token.valido"));
        assert.equal(reference.status, 401);
        revocations.checked.length = 0;
        for (const [label, candidate] of invalid) {
            assert.deepEqual(await snapshot(await app.me(candidate)), reference, `me: ${label}`);
            assert.deepEqual(await snapshot(await app.logout(candidate)), reference, `logout: ${label}`);
        }
        assert.deepEqual(await snapshot(await fetch(`${app.baseURL}${LOGOUT}`, { method: "POST" })), reference);
        assert.deepEqual(revocations.checked, []);
        assert.deepEqual(revocations.revoked, []);
        assert.equal((await app.me(token)).status, 200);
    });
});

void test("un token expirado dentro de la tolerancia sigue aceptado y se puede revocar", async () => {
    await withApp(async (app) => {
        const { userId } = await signUp(app);
        const nearlyExpired = forgeToken(
            VALID_HEADER,
            validClaims(app.clock, { sub: userId, iat: app.clock.seconds() - 903, exp: app.clock.seconds() - 3 }),
        );
        assert.equal((await app.me(nearlyExpired)).status, 200);
        assert.equal((await app.logout(nearlyExpired)).status, 204);
        assert.equal((await app.me(nearlyExpired)).status, 401);
    });
});

void test("un usuario eliminado tras emitir el token da 401 tambien en el logout", async () => {
    await withApp(async (app, revocations) => {
        const { token, userId } = await signUp(app);
        await app.repos.userRepository.delete(userId);
        assert.equal((await app.logout(token)).status, 401);
        assert.deepEqual(revocations.revoked, []);
    });
});

void test("campos en el cuerpo o parametros en la consulta dan 400 y no revocan nada", async () => {
    await withApp(async (app, revocations) => {
        const { token, userId } = await signUp(app);
        const json = { "content-type": "application/json" };
        for (const body of [{ jti: randomUUID() }, { userId }, { token }, { a: 1 }]) {
            const response = await app.logout(token, { headers: json, body: JSON.stringify(body) });
            assert.equal(response.status, 400, JSON.stringify(Object.keys(body)));
            assert.equal(((await readJson(response)).error as { code: string }).code, "invalid_request");
        }
        const query = await fetch(`${app.baseURL}${LOGOUT}?userId=${userId}`, {
            method: "POST",
            headers: { authorization: `Bearer ${token}` },
        });
        assert.equal(query.status, 400);
        assert.deepEqual(revocations.revoked, []);
        assert.equal((await app.me(token)).status, 200);
    });
});

void test("el cuerpo vacio y {} se aceptan", async () => {
    await withApp(async (app) => {
        const { token } = await signUp(app);
        const withEmptyObject = await app.logout(token, {
            headers: { "content-type": "application/json" },
            body: "{}",
        });
        assert.equal(withEmptyObject.status, 204);
        const without = await app.logout(token);
        assert.equal(without.status, 204);
    });
});

void test("otros metodos dan 405 con Allow: POST tras autenticar y 401 sin token", async () => {
    await withApp(async (app) => {
        const { token } = await signUp(app);
        for (const method of ["GET", "PUT", "PATCH", "DELETE"]) {
            const response = await fetch(`${app.baseURL}${LOGOUT}`, {
                method,
                headers: { authorization: `Bearer ${token}` },
            });
            assert.equal(response.status, 405, method);
            assert.equal(response.headers.get("allow"), "POST", method);
            const anonymous = await fetch(`${app.baseURL}${LOGOUT}`, { method });
            assert.equal(anonymous.status, 401, method);
        }
        assert.equal((await app.me(token)).status, 200);
    });
});

void test("la respuesta y el log no contienen el token ni el jti", async () => {
    await withApp(async (app) => {
        const { token } = await signUp(app);
        const jti = tokenIdOf(token);
        const capture = captureConsole();
        let response: Response;
        try {
            response = await app.logout(token);
            await app.logout(token);
        } finally {
            capture.restore();
        }
        const rendered = [...response.headers.entries()].flat().join("\n") + (await response.text()) + capture.output();
        assert.ok(!rendered.includes(token));
        assert.ok(!rendered.includes(jti));
    });
});

void test("el logout no cambia la bitacora de seguridad ni el limitador de login", async () => {
    await withApp(async (app) => {
        const { token } = await signUp(app);
        const before = JSON.stringify(
            await app.repos.securityAuditRepository.search({ page: 1, limit: 100, visibility: { kind: "all" } }),
        );
        await app.logout(token);
        const after = JSON.stringify(
            await app.repos.securityAuditRepository.search({ page: 1, limit: 100, visibility: { kind: "all" } }),
        );
        assert.equal(after, before);
        assert.equal((await app.login({ email: "ana@example.com", password: PASSWORD })).status, 200);
    });
});

void test("una app sin lista explicita crea una en memoria por instancia", async () => {
    const first = await startAuthTestApp();
    const second = await startAuthTestApp();
    try {
        const { token } = await signUp(first);
        await first.logout(token);
        assert.equal((await first.me(token)).status, 401);
        const repeated = await signUp(second);
        assert.equal((await second.me(repeated.token)).status, 200);
    } finally {
        await first.close();
        await second.close();
    }
});
